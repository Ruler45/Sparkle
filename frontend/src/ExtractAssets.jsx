import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { api } from './auth'
import { trackAssetExtractionJobs } from './AssetExtractionMonitor'

export function ExtractAssets({ user, script, scriptRoute, projectId }) {
  const [starting, setStarting] = useState(false)

  async function extract() {
    if (starting) return
    setStarting(true)
    try {
      const { job } = await api(user, `${scriptRoute}/extract-assets`, { method: 'POST' })
      trackAssetExtractionJobs(user.uid, projectId, [job])
      toast.success(`Asset extraction started for ${script.name}`, { description: 'You can keep working while it runs.' })
    } catch (error) {
      toast.error('Could not start asset extraction', { description: error.message })
    } finally {
      setStarting(false)
    }
  }

  return (
    <button className="vw-pill-btn is-accent-tint script-extract-button" type="button"
      disabled={!script.content.trim() || starting} onClick={extract}>
      <Sparkles size={13} aria-hidden="true" />
      <span>{starting ? 'Starting…' : 'Extract assets'}</span>
    </button>
  )
}
