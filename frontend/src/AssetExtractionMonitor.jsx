import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { api, useAuth } from './auth'

const storageKey = 'kronicle.asset-extraction-jobs.v1'
const updateEvent = 'kronicle:asset-extraction-jobs-updated'
const completeEvent = 'kronicle:asset-extraction-complete'
const extractionFailedEvent = 'kronicle:asset-extraction-failed'
const assetGenerationCompleteEvent = 'kronicle:asset-generation-complete'
export const productionJobSettledEvent = 'kronicle:production-job-settled'
export const videoTakeUpdatedEvent = 'kronicle:video-take-updated'
let temporaryJobs = null

function readJobs() {
  if (temporaryJobs) return temporaryJobs
  try {
    const jobs = JSON.parse(localStorage.getItem(storageKey) || '[]')
    return Array.isArray(jobs) ? jobs : []
  } catch {
    return []
  }
}

function writeJobs(jobs) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(jobs))
    temporaryJobs = null
  } catch {
    temporaryJobs = jobs
  }
  window.dispatchEvent(new Event(updateEvent))
}

function subscribeToJobs(onChange) {
  function onStorage(event) { if (event.key === storageKey || event.key === null) onChange() }
  window.addEventListener(updateEvent, onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(updateEvent, onChange)
    window.removeEventListener('storage', onStorage)
  }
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
    stage: job.stage,
    panelId: job.panelId,
    panelIds: job.panelIds,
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

export function trackProductionJob(userId, projectId, job) {
  trackJobs(userId, projectId, [job], 'production-agent')
}

export function trackVideoTakes(userId, projectId, scriptName, takes) {
  const tracked = new Set(readJobs().map(({ jobId }) => jobId))
  const pending = takes.filter((take) => !tracked.has(take.id))
  if (pending.length) trackJobs(userId, projectId, pending.map((take) => ({ ...take, scriptName })), 'video-take')
}

export function usePendingProductionJob(userId, projectId, scriptId) {
  return useSyncExternalStore(subscribeToJobs, () => readJobs().find((job) =>
    job.taskType === 'production-agent' && job.userId === userId && job.projectId === projectId && job.scriptId === scriptId,
  )?.jobId ?? null)
}

export function usePendingPromptPanels(userId, projectId, scriptId) {
  // The job store reads JSON on every call. Keep the snapshot stable between updates.
  const ids = useSyncExternalStore(subscribeToJobs, () => JSON.stringify(readJobs()
    .filter((job) => job.taskType === 'production-agent' && job.userId === userId &&
      job.projectId === projectId && job.scriptId === scriptId && job.panelId)
    .flatMap((job) => job.panelIds?.length ? job.panelIds : [job.panelId])))
  return new Set(JSON.parse(ids))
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
  const location = useLocation()
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  useEffect(() => { navigateRef.current = navigate }, [navigate])

  // Recover active server jobs when opening/refreshing a project view.
  useEffect(() => {
    if (!user?.uid) return undefined
    const projectId = new URLSearchParams(location.search).get('projectId')
    if (!projectId) return undefined
    let cancelled = false
    api(user, `/projects/${encodeURIComponent(projectId)}/jobs?active=1`)
      .then((res) => {
        if (cancelled || !Array.isArray(res?.jobs) || !res.jobs.length) return
        const existing = new Set(readJobs().map(({ jobId }) => jobId))
        const missing = res.jobs.filter((job) => !existing.has(job.id))
        for (const taskType of ['script-extraction', 'production-agent', 'asset-generation']) {
          const group = missing.filter((job) => job.taskType === taskType)
          if (group.length) trackJobs(user.uid, projectId, group, taskType)
        }
      })
      .catch(() => { /* Project access or offline errors handled by the active page. */ })
    return () => { cancelled = true }
  }, [user, location.pathname, location.search])

  useEffect(() => {
    if (!user?.uid) return undefined
    let stopped = false
    let polling = false
    let timer

    function finishProductionJob(job, current) {
      const { projectId, scriptId, scriptName, jobId } = job
      const { status, result, error } = current
      const stage = {
        show_storyboard_table: 'storyboard-table',
        show_storyboard: 'storyboard',
        show_production_assets: 'assets',
        show_creative_plan: 'director',
        confirm_creative_revision: 'director',
        show_video_workspace: 'video-workspace',
      }[result?.action] || current.stage || job.stage || 'script'
      const query = new URLSearchParams({ projectId, episodeId: scriptId, stage })
      const panelId = result?.videoPromptPanelId ?? current.panelId ?? job.panelId
      if (panelId) query.set('panel', panelId)
      const action = { label: 'Open production', onClick: () => navigateRef.current(`/app/project/video-production?${query}`) }
      if (status === 'completed') {
        if (result?.generationJobs?.length) trackAssetGenerationJobs(user.uid, projectId, result.generationJobs)
        if (result?.videoPromptPanelId) toast.success(`Video prompt saved for ${scriptName}`, { action })
        else if (result?.storyboardShotCount) toast.success(`Storyboard built for ${scriptName}`, { description: `${result.storyboardShotCount} ${result.storyboardShotCount === 1 ? 'shot' : 'shots'}`, action })
        else if (result?.storyboardRevisionSaved) toast.success(`Storyboard table saved for ${scriptName}`, { description: `Revision ${result.storyboardRevisionSaved}`, action })
        else if (result?.action === 'confirm_creative_revision') toast.info(`Manual revision ready to review for ${scriptName}`, { action })
        else toast.info(`Production agent replied for ${scriptName}`, { action })
      } else {
        toast.error(`${panelId ? 'Video prompt failed' : 'Production request failed'} for ${scriptName}`, { description: error || 'Try again.', action })
      }
      window.dispatchEvent(new CustomEvent(productionJobSettledEvent, {
        detail: { projectId, scriptId, jobId, panelId, panelIds: job.panelIds, status, result, error },
      }))
    }

    function updateVideoTake(job, take) {
      window.dispatchEvent(new CustomEvent(videoTakeUpdatedEvent, { detail: { projectId: job.projectId, scriptId: job.scriptId, take } }))
      if (take.status !== 'completed' && take.status !== 'failed') return
      const query = new URLSearchParams({ projectId: job.projectId, episodeId: job.scriptId, stage: 'video-workspace', panel: job.panelId })
      const action = { label: 'Open takes', onClick: () => navigateRef.current(`/app/project/video-production?${query}`) }
      if (take.status === 'completed') toast.success(`Video take ready for ${job.scriptName}`, { action })
      else toast.error(`Video take failed for ${job.scriptName}`, { description: take.error, action })
    }

    async function poll() {
      if (stopped || polling) return
      polling = true
      const jobs = readJobs().filter((job) => job.userId === user.uid)
      const completedIds = new Set()
      await Promise.all(jobs.map(async (job) => {
        const project = encodeURIComponent(job.projectId)
        const route = job.taskType === 'video-take'
          ? `/projects/${project}/production-agent/video-takes/${encodeURIComponent(job.jobId)}`
          : job.taskType === 'production-agent'
          ? `/projects/${project}/production-agent/jobs/${encodeURIComponent(job.jobId)}`
          : job.taskType === 'asset-generation'
          ? `/projects/${project}/sections/asset-center/generations/${encodeURIComponent(job.jobId)}`
          : `/projects/${project}/sections/script-management/extractions/${encodeURIComponent(job.jobId)}`
        try {
          const current = await api(user, route)
          if (stopped) return
          if (job.taskType === 'video-take') updateVideoTake(job, current)
          if (current.status === 'queued' || current.status === 'running') return
          completedIds.add(job.jobId)
          if (job.taskType === 'video-take' || job.taskType === 'asset-generation') {
            window.dispatchEvent(new CustomEvent('sparkle:billing-updated'))
          }
          if (job.taskType === 'video-take') return
          if (job.taskType === 'production-agent') finishProductionJob(job, current)
          else if (current.status === 'completed' || current.status === 'succeeded') {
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
            const errorMessage = current.error || 'Try again.'
            const label = job.taskType === 'asset-generation' ? `Image generation failed for ${job.assetName}` : `Asset extraction failed for ${job.scriptName}`
            toast.error(label, { description: errorMessage })
            if (job.taskType === 'script-extraction') {
              window.dispatchEvent(new CustomEvent(extractionFailedEvent, {
                detail: { projectId: job.projectId, scriptId: job.scriptId, jobId: job.jobId, error: errorMessage },
              }))
            }
          }
        } catch (error) {
          if (!stopped && (error.status === 403 || error.status === 404 || /job not found|project not found|access changed/i.test(error.message))) {
            completedIds.add(job.jobId)
            if (job.taskType === 'video-take') updateVideoTake(job, { id: job.jobId, panelId: job.panelId, status: 'failed', error: error.message })
            else if (job.taskType === 'production-agent') finishProductionJob(job, { status: 'failed', error: error.message })
            else if (job.taskType === 'asset-generation') toast.error(`Could not finish checking ${job.assetName}`, { description: error.message })
            else {
              toast.error(`Asset extraction failed for ${job.scriptName}`, { description: error.message })
              window.dispatchEvent(new CustomEvent(extractionFailedEvent, {
                detail: { projectId: job.projectId, scriptId: job.scriptId, jobId: job.jobId, error: error.message },
              }))
            }
          }
        }
      }))
      if (completedIds.size) {
        const remaining = readJobs().filter(({ jobId }) => !completedIds.has(jobId))
        writeJobs(remaining)
      }
      polling = false
      if (!stopped && readJobs().some((job) => job.userId === user.uid)) {
        timer = window.setTimeout(poll, 1800)
      }
    }

    function wake() {
      window.clearTimeout(timer)
      void poll()
    }
    const unsubscribe = subscribeToJobs(wake)
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      unsubscribe()
    }
  }, [user])

  return null
}

export const assetExtractionCompleteEvent = completeEvent
export const assetExtractionFailedEvent = extractionFailedEvent
export { assetGenerationCompleteEvent, updateEvent as assetGenerationJobsUpdatedEvent }
