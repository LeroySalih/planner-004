'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import { z } from 'zod'

import { requireRole } from '@/lib/auth'
import {
  MergeRefusedError,
  chooseDefaultKeep,
  findLikelyDuplicatePupils,
  mergePupilAccounts,
  mergeRefusal,
  readMergeAccountSummaries,
  searchPupilsForMerge,
  type MergeAccountSummary,
  type MergeResult,
} from '@/lib/pupil-merge/store'
import { withTelemetry } from '@/lib/telemetry'

// "Merge pupil accounts" on /groups. Admin only. Errors are logged with user
// ids only, never a pupil's name or email.

type Result<T> = { data: T | null; error: string | null }

const ROUTE_TAG = '/groups'

export type PupilMergePreview = {
  accounts: [MergeAccountSummary, MergeAccountSummary]
  defaultKeepUserId: string
  refusal: string | null
}

const SearchSchema = z.string().trim().max(100)
const PairSchema = z.object({
  keepUserId: z.string().trim().min(1),
  mergeUserId: z.string().trim().min(1),
})

export async function searchPupilsForMergeAction(term: string): Promise<Result<MergeAccountSummary[]>> {
  return withTelemetry({ routeTag: ROUTE_TAG, functionName: 'searchPupilsForMergeAction' }, async () => {
    try {
      await requireRole('admin')
      const parsed = SearchSchema.safeParse(term)
      if (!parsed.success) return { data: null, error: 'Search is too long.' }
      return { data: await searchPupilsForMerge(parsed.data), error: null }
    } catch (error) {
      unstable_rethrow(error)
      console.error('[pupil-merge] search failed', error)
      return { data: null, error: 'Could not search pupils.' }
    }
  })
}

export async function readLikelyDuplicatePupilsAction(): Promise<Result<MergeAccountSummary[][]>> {
  return withTelemetry({ routeTag: ROUTE_TAG, functionName: 'readLikelyDuplicatePupilsAction' }, async () => {
    try {
      await requireRole('admin')
      return { data: await findLikelyDuplicatePupils(), error: null }
    } catch (error) {
      unstable_rethrow(error)
      console.error('[pupil-merge] duplicate scan failed', error)
      return { data: null, error: 'Could not look for duplicate pupils.' }
    }
  })
}

export async function readPupilMergePreviewAction(input: {
  firstUserId: string
  secondUserId: string
}): Promise<Result<PupilMergePreview>> {
  return withTelemetry({ routeTag: ROUTE_TAG, functionName: 'readPupilMergePreviewAction' }, async () => {
    try {
      await requireRole('admin')
      const parsed = PairSchema.safeParse({ keepUserId: input.firstUserId, mergeUserId: input.secondUserId })
      if (!parsed.success) return { data: null, error: 'Choose two accounts.' }
      const accounts = await readMergeAccountSummaries([parsed.data.keepUserId, parsed.data.mergeUserId])
      if (accounts.length !== 2) return { data: null, error: 'Choose two different accounts that exist.' }
      const [first, second] = accounts
      const keep = chooseDefaultKeep(first, second)
      const merge = keep === first ? second : first
      return {
        data: { accounts: [first, second], defaultKeepUserId: keep.userId, refusal: mergeRefusal(keep, merge) },
        error: null,
      }
    } catch (error) {
      unstable_rethrow(error)
      console.error('[pupil-merge] preview failed', error)
      return { data: null, error: 'Could not load the two accounts.' }
    }
  })
}

export async function mergePupilAccountsAction(input: {
  keepUserId: string
  mergeUserId: string
}): Promise<Result<MergeResult>> {
  return withTelemetry({ routeTag: ROUTE_TAG, functionName: 'mergePupilAccountsAction' }, async () => {
    const parsed = PairSchema.safeParse(input)
    try {
      const profile = await requireRole('admin')
      if (!parsed.success) return { data: null, error: 'Choose the account to keep and the account to merge.' }
      const result = await mergePupilAccounts({ ...parsed.data, mergedBy: profile.userId })
      revalidatePath('/groups')
      revalidatePath('/groups/[groupId]', 'page')
      return { data: result, error: null }
    } catch (error) {
      unstable_rethrow(error)
      if (error instanceof MergeRefusedError) return { data: null, error: error.message }
      console.error('[pupil-merge] merge failed', {
        keepUserId: parsed.success ? parsed.data.keepUserId : null,
        mergeUserId: parsed.success ? parsed.data.mergeUserId : null,
        error: error instanceof Error ? error.message : String(error),
      })
      return { data: null, error: 'Could not merge the accounts. Nothing was changed.' }
    }
  })
}
