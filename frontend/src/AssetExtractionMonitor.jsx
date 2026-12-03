import { useEffect } from 'react'
import { toast } from 'sonner'
import { api, useAuth } from './auth'

const storageKey = 'kronicle.asset-extraction-jobs.v1'
const updateEvent = 'kronicle:asset-extraction-jobs-updated'
const completeEvent = 'kronicle:asset-extraction-complete'
const assetGenerationCompleteEvent = 'kronicle:asset-generation-complete'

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

function trackJobs(userId, projectId, jobs, taskType) {
  const current = readJobs()
  const additions = jobs.map((job) => ({
    taskType,
    userId,
    projectId,
    jobId: job.id,
    scriptId: job.scriptId,
    scriptName: job.scriptName,
    assetId: job.assetId,
    assetName: job.assetName,
    kind: job.kind,
  }))
  const ids = new Set(additions.map(({ jobId }) => jobId))
  writeJobs([...current.filter(({ jobId }) => !ids.has(jobId)), ...additions])
}

export function trackAssetExtractionJobs(userId, projectId, jobs) {
  trackJobs(userId, projectId, jobs, 'script-extraction')
}

export function trackAssetGenerationJobs(userId, projectId, jobs) {
  trackJobs(userId, projectId, jobs, 'asset-generation')
}

export function getGeneratingAssetIds(userId, projectId, kind = 'image') {
  return new Set(readJobs()
    .filter((job) => job.userId === userId && job.projectId === projectId &&
      job.taskType === 'asset-generation' && job.kind === kind)
    .map(({ assetId }) => assetId)
    .filter(Boolean))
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
        const project = encodeURIComponent(job.projectId)
        const route = job.taskType === 'asset-generation'
          ? `/projects/${project}/sections/asset-center/generations/${encodeURIComponent(job.jobId)}`
          : `/projects/${project}/sections/script-management/extractions/${encodeURIComponent(job.jobId)}`
        try {
          const current = await api(user, route)
          if (current.status === 'queued' || current.status === 'running') return
          completedIds.add(job.jobId)
          if (current.status === 'completed') {
            if (job.taskType === 'asset-generation') {
              toast.success(job.kind === 'prompt' ? `Prompt generated for ${job.assetName}` : `Image generated for ${job.assetName}`)
              window.dispatchEvent(new CustomEvent(assetGenerationCompleteEvent, {
                detail: { projectId: job.projectId, assetId: job.assetId, kind: job.kind, result: current.result },
              }))
            } else {
              const { created = 0, updated = 0, skipped = 0 } = current.result ?? {}
              toast.success(`Asset extraction finished for ${job.scriptName}`, {
                description: [
                  created ? `Added ${created} asset${created === 1 ? '' : 's'}` : '',
                  updated ? `refreshed ${updated} character description${updated === 1 ? '' : 's'}` : '',
                  skipped ? `skipped ${skipped} duplicate${skipped === 1 ? '' : 's'}` : '',
                ].filter(Boolean).join(', ') || 'No new assets or character descriptions needed updating.',
              })
              window.dispatchEvent(new CustomEvent(completeEvent, {
                detail: { projectId: job.projectId, scriptId: job.scriptId },
              }))
            }
          } else {
            const label = job.taskType === 'asset-generation' ? `Image generation failed for ${job.assetName}` : `Asset extraction failed for ${job.scriptName}`
            toast.error(label, { description: current.error || 'Try again.' })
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
export { assetGenerationCompleteEvent, updateEvent as assetGenerationJobsUpdatedEvent }
