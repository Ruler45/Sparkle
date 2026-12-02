import { useEffect } from 'react'
import { toast } from 'sonner'
import { api, useAuth } from './auth'

const storageKey = 'kronicle.asset-extraction-jobs.v1'
const updateEvent = 'kronicle:asset-extraction-jobs-updated'
const completeEvent = 'kronicle:asset-extraction-complete'

function readJobs() {
  try {
    const jobs = JSON.parse(localStorage.getItem(storageKey) || '[]')
    return Array.isArray(jobs) ? jobs : []
  } catch {
    return []
  }
}

function writeJobs(jobs) {
  localStorage.setItem(storageKey, JSON.stringify(jobs))
  window.dispatchEvent(new Event(updateEvent))
}

export function trackAssetExtractionJobs(userId, projectId, jobs) {
  const current = readJobs()
  const additions = jobs.map((job) => ({
    userId,
    projectId,
    jobId: job.id,
    scriptId: job.scriptId,
    scriptName: job.scriptName,
  }))
  const ids = new Set(additions.map(({ jobId }) => jobId))
  writeJobs([...current.filter(({ jobId }) => !ids.has(jobId)), ...additions])
}

export function AssetExtractionMonitor() {
  const { user } = useAuth()

  useEffect(() => {
    if (!user?.uid) return undefined
    let stopped = false
    let timer

    async function poll() {
      if (stopped) return
      const jobs = readJobs().filter((job) => job.userId === user.uid)
      const completedIds = new Set()
      await Promise.all(jobs.map(async (job) => {
        const route = `/projects/${encodeURIComponent(job.projectId)}/sections/script-management/extractions/${encodeURIComponent(job.jobId)}`
        try {
          const current = await api(user, route)
          if (current.status === 'queued' || current.status === 'running') return
          completedIds.add(job.jobId)
          if (current.status === 'completed') {
            const { created = 0, skipped = 0 } = current.result ?? {}
            toast.success(`Asset extraction finished for ${job.scriptName}`, {
              description: created
                ? `Added ${created} asset${created === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} duplicate${skipped === 1 ? '' : 's'}` : ''}.`
                : 'No new assets were found.',
            })
            window.dispatchEvent(new CustomEvent(completeEvent, {
              detail: { projectId: job.projectId, scriptId: job.scriptId },
            }))
          } else {
            toast.error(`Asset extraction failed for ${job.scriptName}`, { description: current.error || 'Try again.' })
          }
        } catch (error) {
          if (/job not found|project not found|access changed/i.test(error.message)) {
            completedIds.add(job.jobId)
            toast.error(`Could not finish checking ${job.scriptName}`, { description: error.message })
          }
        }
      }))
      if (completedIds.size) {
        const remaining = readJobs().filter(({ jobId }) => !completedIds.has(jobId))
        writeJobs(remaining)
      }
      if (!stopped && readJobs().some((job) => job.userId === user.uid)) {
        timer = window.setTimeout(poll, 1800)
      }
    }

    function wake() {
      window.clearTimeout(timer)
      void poll()
    }
    window.addEventListener(updateEvent, wake)
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      window.removeEventListener(updateEvent, wake)
    }
  }, [user])

  return null
}

export const assetExtractionCompleteEvent = completeEvent
