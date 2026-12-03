"use client"

import { useCallback, useEffect, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Search, Users } from "lucide-react"
import { toast } from "sonner"

import {
  mergePupilAccountsAction,
  readLikelyDuplicatePupilsAction,
  readPupilMergePreviewAction,
  searchPupilsForMergeAction,
  type MergeAccountSummary,
  type PupilMergePreview,
} from "@/lib/server-updates"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { cn } from "@/lib/utils"

function displayName(account: MergeAccountSummary) {
  const name = `${account.firstName ?? ""} ${account.lastName ?? ""}`.trim()
  return name.length > 0 ? name : account.userId
}

function formatDate(value: string | null) {
  if (!value) return "Never"
  const date = new Date(value)
  const pad = (n: number) => n.toString().padStart(2, "0")
  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()}`
}

function AccountLine({ account }: { account: MergeAccountSummary }) {
  return (
    <div className="min-w-0">
      <p className="truncate font-medium">{displayName(account)}</p>
      <p className="truncate text-xs text-muted-foreground">
        {account.email ?? "No email"} · {account.groups.length > 0 ? account.groups.join(", ") : "No classes"} ·{" "}
        {account.signInCount} sign-ins
      </p>
    </div>
  )
}

export function MergePupilsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter()
  const [duplicates, setDuplicates] = useState<MergeAccountSummary[][] | null>(null)
  const [term, setTerm] = useState("")
  const [results, setResults] = useState<MergeAccountSummary[] | null>(null)
  const [picked, setPicked] = useState<MergeAccountSummary[]>([])
  const [preview, setPreview] = useState<PupilMergePreview | null>(null)
  const [keepUserId, setKeepUserId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isSearching, startSearch] = useTransition()
  const [isLoadingPreview, startPreview] = useTransition()
  const [isMerging, startMerge] = useTransition()

  const reset = useCallback(() => {
    setTerm("")
    setResults(null)
    setPicked([])
    setPreview(null)
    setKeepUserId(null)
    setError(null)
  }, [])

  const loadDuplicates = useCallback(() => {
    void readLikelyDuplicatePupilsAction().then((result) => {
      if (result.error) setError(result.error)
      setDuplicates(result.data ?? [])
    })
  }, [])

  useEffect(() => {
    if (!open) return
    reset()
    loadDuplicates()
  }, [open, reset, loadDuplicates])

  const loadPreview = useCallback((first: MergeAccountSummary, second: MergeAccountSummary) => {
    setPicked([first, second])
    setError(null)
    startPreview(async () => {
      const result = await readPupilMergePreviewAction({ firstUserId: first.userId, secondUserId: second.userId })
      if (result.error || !result.data) {
        setError(result.error ?? "Could not load the two accounts.")
        return
      }
      setPreview(result.data)
      setKeepUserId(result.data.defaultKeepUserId)
    })
  }, [])

  const handleSearch = () => {
    setError(null)
    startSearch(async () => {
      const result = await searchPupilsForMergeAction(term)
      if (result.error) setError(result.error)
      setResults(result.data ?? [])
    })
  }

  const handlePick = (account: MergeAccountSummary) => {
    if (picked.some((p) => p.userId === account.userId)) return
    if (picked.length === 0) {
      setPicked([account])
      return
    }
    loadPreview(picked[0], account)
  }

  const keep = preview?.accounts.find((a) => a.userId === keepUserId) ?? null
  const merge = preview?.accounts.find((a) => a.userId !== keepUserId) ?? null
  const refusal = preview && keep && merge ? preview.refusal : null

  const handleMerge = () => {
    if (!keep || !merge) return
    startMerge(async () => {
      const result = await mergePupilAccountsAction({ keepUserId: keep.userId, mergeUserId: merge.userId })
      if (result.error || !result.data) {
        setError(result.error ?? "Could not merge the accounts.")
        toast.error(result.error ?? "Could not merge the accounts.")
        return
      }
      const moved = result.data.counts.submissions ?? 0
      toast.success(`Merged into ${displayName(keep)}. ${moved} submission${moved === 1 ? "" : "s"} moved.`)
      onOpenChange(false)
      router.refresh()
    })
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!isMerging ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Merge pupil accounts</DialogTitle>
          <DialogDescription>
            Pick two accounts that belong to the same pupil. Everything from the merged account (work, marks,
            feedback, files and classes) moves to the account you keep, and the merged account can no longer sign in.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        ) : null}

        {!preview ? (
          <div className="flex flex-col gap-6">
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">Pupils with the same name</h3>
              {duplicates === null ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Looking for duplicates…
                </p>
              ) : duplicates.length === 0 ? (
                <p className="text-sm text-muted-foreground">No two active pupils share a name.</p>
              ) : (
                <ul className="flex flex-col divide-y rounded-md border">
                  {duplicates.map((set) => (
                    <li key={set.map((a) => a.userId).join("|")} className="flex flex-col gap-2 p-3">
                      {set.map((account) => (
                        <AccountLine key={account.userId} account={account} />
                      ))}
                      {set.length >= 2 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="self-start"
                          disabled={isLoadingPreview}
                          onClick={() => loadPreview(set[0], set[1])}
                        >
                          Review {set.length > 2 ? "the first two" : "these two"}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">Or find two accounts</h3>
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  handleSearch()
                }}
              >
                <Input
                  value={term}
                  onChange={(event) => setTerm(event.target.value)}
                  placeholder="Name or email"
                  aria-label="Search pupils"
                />
                <Button type="submit" variant="outline" disabled={isSearching || term.trim().length < 2}>
                  {isSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  <span className="ml-2">Search</span>
                </Button>
              </form>
              {picked.length === 1 ? (
                <p className="text-sm">
                  First account: <span className="font-medium">{displayName(picked[0])}</span>. Now pick the second.
                </p>
              ) : null}
              {results ? (
                results.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No active pupils match.</p>
                ) : (
                  <ul className="flex flex-col divide-y rounded-md border">
                    {results.map((account) => {
                      const isPicked = picked.some((p) => p.userId === account.userId)
                      return (
                        <li key={account.userId} className="flex items-center justify-between gap-3 p-3">
                          <AccountLine account={account} />
                          <Button
                            type="button"
                            size="sm"
                            variant={isPicked ? "secondary" : "outline"}
                            disabled={isPicked || isLoadingPreview}
                            onClick={() => handlePick(account)}
                          >
                            {isPicked ? "Picked" : "Pick"}
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                )
              ) : null}
            </section>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-sm">Choose the account to keep. It starts on the one with the most sign-ins.</p>
            <RadioGroup
              value={keepUserId ?? undefined}
              onValueChange={setKeepUserId}
              className="grid gap-3 sm:grid-cols-2"
            >
              {preview.accounts.map((account) => {
                const selected = account.userId === keepUserId
                return (
                  <Label
                    key={account.userId}
                    htmlFor={`keep-${account.userId}`}
                    className={cn(
                      "flex cursor-pointer flex-col gap-2 rounded-lg border p-4 font-normal",
                      selected ? "border-primary bg-primary/5" : "border-border",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <RadioGroupItem id={`keep-${account.userId}`} value={account.userId} />
                      <span className="font-semibold">{selected ? "Keep" : "Merge and make inactive"}</span>
                    </div>
                    <p className="text-base font-medium">{displayName(account)}</p>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                      <dt className="text-muted-foreground">Email</dt>
                      <dd className="break-all">{account.email ?? "None"}</dd>
                      <dt className="text-muted-foreground">Classes</dt>
                      <dd>{account.groups.length > 0 ? account.groups.join(", ") : "None"}</dd>
                      <dt className="text-muted-foreground">Sign-ins</dt>
                      <dd>{account.signInCount}</dd>
                      <dt className="text-muted-foreground">Last sign-in</dt>
                      <dd>{formatDate(account.lastSignInAt)}</dd>
                      <dt className="text-muted-foreground">Submissions</dt>
                      <dd>{account.submissionCount}</dd>
                    </dl>
                  </Label>
                )
              })}
            </RadioGroup>

            {refusal ? (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {refusal}
              </div>
            ) : keep && merge ? (
              <p className="rounded-md bg-muted px-3 py-2 text-sm">
                All work, marks, feedback, files and classes of <strong>{displayName(merge)}</strong>
                {merge.email ? ` (${merge.email})` : ""} move to <strong>{displayName(keep)}</strong>
                {keep.email ? ` (${keep.email})` : ""}. Where both accounts did the same activity, the most recent work
                counts. The merged account is made inactive and cannot be undone from here.
              </p>
            ) : null}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          {preview ? (
            <>
              <Button type="button" variant="outline" disabled={isMerging} onClick={reset}>
                Back
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={isMerging || !keep || !merge || Boolean(refusal)}
                onClick={handleMerge}
              >
                {isMerging ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Users className="mr-2 h-4 w-4" />}
                Merge accounts
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
