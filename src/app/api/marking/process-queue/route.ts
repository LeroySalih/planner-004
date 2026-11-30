import { NextResponse } from "next/server";
import {
  logQueueEvent,
  logTriggerResponse,
  scheduleWakeForDelayedJobs,
  processNextQueueItem,
  pruneCompletedQueueItems,
  recoverStuckItems,
} from "@/lib/ai/marking-queue";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const secret = process.env.MARKING_QUEUE_SECRET;
  const authHeader = request.headers.get("Authorization");

  if (!secret || authHeader !== `Bearer ${secret}`) {
    console.warn(
      `[api/marking/process-queue] Refused (401): ${!secret ? "MARKING_QUEUE_SECRET is not set" : authHeader ? "wrong secret" : "no Authorization header"}`,
    );
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  console.log("[api/marking/process-queue] Processor started");

  let remaining = 0;
  try {
    await logQueueEvent("info", "Queue processor triggered");

    // 1. Recover any stuck items (housekeeping)
    await recoverStuckItems();

    // 2. Prune old items (housekeeping)
    await pruneCompletedQueueItems();

    // 3. Process batch
    const result = await processNextQueueItem();
    remaining = result.remaining;
    console.log(`[api/marking/process-queue] Processed ${result.processed}, ${remaining} remaining`);
    // Nothing due now: come back when a delayed job is (a self-chain covers the rest).
    if (remaining === 0) await scheduleWakeForDelayedJobs();

    return NextResponse.json({
      success: true,
      processed: result.processed,
      remaining,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await logQueueEvent("error", "Queue processor API failed", {
      error: errorMessage,
    });
    console.error("[api/marking/process-queue] Error:", error);

    // Attempt to get remaining count even on error to decide if we should retry/continue
    // This might fail if DB is down, but worth a try to keep chain alive
    try {
      const { rows } = await import("@/lib/db").then((m) =>
        m.query(
          `select
             (select count(*) from external_jobs j join submissions s on s.submission_id=j.payload->>'submissionId' where j.job_type in ('ai_mark','ai_read') and j.status='pending' and s.mark_status in ('waiting','marking') and j.process_after<=now() and j.attempts<j.max_attempts)
           + (select count(*) from external_jobs j join revision_answers r on r.answer_id=(j.payload->>'submissionId')::uuid where j.job_type='ai_mark' and j.status='pending' and j.payload->>'assignmentId'='revision' and r.status='pending_marking' and j.process_after<=now() and j.attempts<j.max_attempts)
             as count`,
        )
      );
      remaining = parseInt(rows[0].count as string, 10);
    } catch (e) { /* ignore */ }

    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  } finally {
    // 4. Self-chain if more items remain (Robust logging)
    if (remaining > 0) {
      const baseUrl = process.env.AI_MARKING_CALLBACK_URL
        ? new URL(process.env.AI_MARKING_CALLBACK_URL).origin
        : new URL(request.url).origin;

      await logQueueEvent(
        "info",
        `Self-chaining: ${remaining} items remaining`,
      );

      // Trigger next item in background
      void fetch(`${baseUrl}/api/marking/process-queue`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
        },
      })
        .then((response) => logTriggerResponse("self-chain", response))
        .catch((err) => console.error("Failed to self-chain:", err));
    }
  }
}
