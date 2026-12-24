import { Component, Suspense, useEffect, useRef, useState } from 'react'
import { BookOpen, ChevronLeft, ChevronsUpDown, Clapperboard, Coins, CreditCard, Film, FolderOpen, LayoutGrid, LogOut, PanelLeftClose, PanelLeftOpen, Plus, Search, Shield, Users } from 'lucide-react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api, useAuth } from './auth'
import { BillingProvider, CreditBadge, notifyBillingUpdated } from './billing'
import { assetGenerationCompleteEvent } from './AssetExtractionMonitor'
import { Brand } from './Landing'
import { projectPages } from './ProjectSections'
import { Feedback, useResource, useSessionDraft } from './Resource'
import { workspaceBoundaryKey } from './workspaceRouteKey.mjs'
import { Modal } from './Modal'
import { defaultImageModels, ImageModelOptions } from './ImageGenerationOptions'
import { ProjectOverviewTabs, ProjectProgressSummary, ProjectStudioPanels, studioOverviewTabs } from './ProjectStudioPanels'

const formats = ['Feature film', 'Short film', 'Series', 'Documentary', 'Other']
const projectTypes = { independent: 'Independent', 'video-production': 'Video production', complete: 'Complete' }
const projectUrl = ({ id, type }) => `/app/project${type === 'independent' ? '/independent-videos' : ''}?projectId=${encodeURIComponent(id)}`
const roles = ['user', 'researcher', 'writer', 'producer', 'admin']
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function Avatar({ name }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => [...part][0]).join('').toUpperCase()
  return <span className="avatar" aria-hidden="true">{initials}</span>
}

function SidebarAccount({ user, profile, leave }) {
  if (!user) return null
  const label = user.displayName || user.email
  return (
    <details className="sidebar-account">
      <summary title={label}>
        <Avatar name={label} />
        <span className="sidebar-account-text project-sidebar-label">
          <span className="sidebar-account-name">{label}</span>
          {profile?.role && <span className="sidebar-account-role">{profile.role}</span>}
        </span>
        <ChevronsUpDown size={13} className="sidebar-account-caret project-sidebar-label" aria-hidden="true" />
      </summary>
      <div className="sidebar-account-menu">
        <div className="sidebar-account-meta">
          <strong>{label}</strong>
          {profile?.role && <span>{profile.role}</span>}
        </div>
        <button type="button" onClick={leave}><LogOut size={13} /> Sign out</button>
      </div>
    </details>
  )
}

class WorkspaceErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  componentDidCatch(error) {
    console.error('Sparkle UI error boundary caught:', error)
  }
  render() {
    if (this.state.error) {
      return (
        <section className="po-card" role="alert" style={{ margin: 24, padding: 20 }}>
          <h1>Something went wrong in this view</h1>
          <p className="p2-muted">{this.state.error.message || 'An unexpected rendering error occurred.'}</p>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button type="button" className="button button-primary compact" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
            <button type="button" className="button button-outline compact" onClick={() => window.location.reload()}>
              Reload page
            </button>
          </div>
        </section>
      )
    }
    return this.props.children
  }
}

// Compact navigation for narrow workspaces avoids clipping a horizontal desktop rail.
function MobileNavigation({ label, options }) {
  const navigate = useNavigate()
  const location = useLocation()
  const current = options.find(option => option.to.split('?')[0] === location.pathname)
  return <label className="mobile-workspace-nav"><span>{label}</span>
    <select aria-label={label} value={current?.to || ''} onChange={event => { if (event.target.value) navigate(event.target.value) }}>
      {!current && <option value="" disabled>Select a page</option>}
      {options.map(option => <option key={option.to} value={option.to}>{option.label}</option>)}
    </select>
  </label>
}
export function Workspace() {
  const { user, ready, logout } = useAuth()
  const profile = useResource(user, '/me')
  const [signOutError, setSignOutError] = useState('')
  const navigate = useNavigate()
  const location = useLocation()
  const projectView = location.pathname === '/app/project' || location.pathname.startsWith('/app/project/')
  const independentOnly = Boolean(profile.data?.independentOnly)
  const homeRoute = independentOnly ? (profile.data?.role === 'researcher' && profile.data?.microdramaResearchEnabled ? '/app/research' : '/app/independent-videos') : '/app'

  async function leave() {
    setSignOutError('')
    try {
      await logout()
      navigate('/', { replace: true })
    } catch {
      setSignOutError('Could not sign out. Try again.')
    }
  }

  useEffect(() => {
    const onGenDone = () => notifyBillingUpdated()
    window.addEventListener(assetGenerationCompleteEvent, onGenDone)
    return () => window.removeEventListener(assetGenerationCompleteEvent, onGenDone)
  }, [])

  useEffect(() => {
    if (!independentOnly) return
    const allowedTopLevel = (
      location.pathname === '/app/independent-videos'
      || location.pathname === '/app/billing'
      || (profile.data?.microdramaResearchEnabled && location.pathname === '/app/research')
      || location.pathname === '/app/project/independent-videos'
    )
    if (!allowedTopLevel && !projectView) {
      navigate(homeRoute, { replace: true })
    }
  }, [independentOnly, location.pathname, projectView, navigate, homeRoute, profile.data?.microdramaResearchEnabled])

  if (ready && !user) return <Navigate to="/" replace />
  return (
    <BillingProvider user={user} enabled={Boolean(profile.data)}>
    <div className="workspace">
      {!projectView && (
        <nav className="workspace-sidebar" aria-label="Workspace">
                    <div className="sidebar-brand-row"><Brand to={homeRoute} /></div>
          <MobileNavigation label="Workspace page" options={[
            ...(!independentOnly ? [{ label: 'Projects', to: '/app' }] : []),
            { label: 'Independent videos', to: '/app/independent-videos' },
            ...(profile.data?.microdramaResearchEnabled ? [{ label: 'Research', to: '/app/research' }] : []),
            { label: 'Billing & credits', to: '/app/billing' },
            ...(profile.data?.role === 'admin' ? [{ label: 'Billing admin', to: '/app/admin/billing' }, { label: 'Team', to: '/app/team' }, { label: 'Handbooks', to: '/app/handbooks' }] : []),
          ]} />
          <div className="sidebar-nav-group">
            {!independentOnly && <NavLink to="/app" end><LayoutGrid size={15} /><span>Projects</span></NavLink>}
            <NavLink to="/app/independent-videos"><Film size={15} /><span>Independent videos</span></NavLink>
            {profile.data?.microdramaResearchEnabled && <NavLink to="/app/research"><Search size={15}/><span>Research</span></NavLink>}
            <NavLink to="/app/billing"><CreditCard size={15} /><span>Billing & credits</span></NavLink>
          </div>
          {profile.data?.role === 'admin' && (
            <div className="sidebar-nav-group">
              <span className="sidebar-section-label">Admin</span>
              <NavLink to="/app/admin/billing"><Coins size={15} /><span>Billing admin</span></NavLink>
              <NavLink to="/app/team"><Shield size={15} /><span>Team</span></NavLink>
              <NavLink to="/app/handbooks"><BookOpen size={15} /><span>Handbooks</span></NavLink>
            </div>
          )}
          <div className="sidebar-credit-slot"><CreditBadge /></div>
          <SidebarAccount user={user} profile={profile.data} leave={leave} />
        </nav>
      )}
      <main className={`app-main page-width${projectView ? '' : ' has-workspace-sidebar'}`}>
        {signOutError && <p className="form-error" role="alert">{signOutError}</p>}
        {profile.data ? <WorkspaceErrorBoundary key={workspaceBoundaryKey(location.pathname, location.search)}><Outlet context={{ user, profile: profile.data, leave, refreshProfile: profile.reload }} /></WorkspaceErrorBoundary> : <Feedback resource={profile} loading="Opening your workspace…" />}
      </main>
    </div>
    </BillingProvider>
  )
}

function ProjectForm({ initialType = 'video-production', lockType = false, simplified = false, user, project, saving, error, onSubmit, onCancel }) {
  const handbooks = useResource(user, simplified ? null : '/handbooks')
  const imageOptionsResource = useResource(user, simplified ? null : '/image-options')
  const videoOptionsResource = useResource(user, simplified ? null : '/video-options')
  const visualOptions = handbooks.data?.visualHandbooks ?? []
  const directorOptions = handbooks.data?.directorsHandbooks ?? []
  const imageModels = imageOptionsResource.data?.models ?? defaultImageModels
  const videoModels = videoOptionsResource.data?.models ?? []
  const defaultImageModelId = imageOptionsResource.data?.defaultModel ?? defaultImageModels[0].id
  const defaultVideoModelId = videoOptionsResource.data?.defaultModel ?? videoModels[0]?.id ?? 'seedance-2.0'
  const [baseImageModel, setBaseImageModel] = useState(project?.baseImageModel || defaultImageModelId)
  const [baseVideoModel, setBaseVideoModel] = useState(project?.baseVideoModel || defaultVideoModelId)
  const [videoAspectRatio, setVideoAspectRatio] = useState(project?.videoAspectRatio || '')
  const [visualHandbookId, setVisualHandbookId] = useState(project?.visualHandbookId || 'us-drama')
  const [visualHandbook, setVisualHandbook] = useState(project?.visualHandbook || '')
  const [customVisualOpen, setCustomVisualOpen] = useState(Boolean(project?.visualHandbook) || project?.visualHandbookId === 'custom')
  const [directorsHandbookId, setDirectorsHandbookId] = useState(project?.directorsHandbookId || 'classical-drama')
  const [directorsHandbook, setDirectorsHandbook] = useState(project?.directorsHandbook || '')
  const [customDirectorOpen, setCustomDirectorOpen] = useState(Boolean(project?.directorsHandbook) || project?.directorsHandbookId === 'custom')

  const selectedVisual = visualOptions.find((item) => item.id === visualHandbookId)
  const selectedDirector = directorOptions.find((item) => item.id === directorsHandbookId)
  const lockedVideoModelLabel = videoModels.find((item) => item.id === project?.baseVideoModel)?.name ?? project?.baseVideoModel ?? defaultVideoModelId

  function submit(event) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    if (simplified) {
      onSubmit({
        title: values.title,
        description: values.description ?? '',
        type: initialType,
      })
      return
    }
    onSubmit({
      ...values,
      baseImageModel,
      ...(project ? {} : { baseVideoModel, videoAspectRatio }),
      visualHandbookId,
      visualHandbook: customVisualOpen || visualHandbookId === 'custom' ? visualHandbook : '',
      directorsHandbookId,
      directorsHandbook: customDirectorOpen || directorsHandbookId === 'custom' ? directorsHandbook : '',
    })
  }
  if (simplified) {
    return (
      <form className="project-form" onSubmit={submit}>
        <label>Project name<input data-initial-focus name="title" required maxLength={120} defaultValue={project?.title} placeholder="Enter a project name" /></label>
        <label>Description <span className="optional">(optional)</span><textarea name="description" maxLength={1000} rows={4} defaultValue={project?.description} placeholder="What is this video project about?" /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions">
          <button className="button button-outline" type="button" disabled={saving} onClick={onCancel}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : project ? 'Save changes' : 'Create project'}</button>
        </div>
      </form>
    )
  }
  return (
    <form className="project-form" onSubmit={submit}>
      <label>Project name<input data-initial-focus name="title" required maxLength={120} defaultValue={project?.title} placeholder="Enter a project name" /></label>
      <div className="field-pair">
        <label>Format<select name="format" defaultValue={project?.format || formats[0]}>{formats.map((format) => <option key={format}>{format}</option>)}</select></label>
        {project
          ? <label>Type<input value={projectTypes[project.type]} readOnly /></label>
          : lockType
            ? <label>Type<input value={projectTypes[initialType]} readOnly /><input type="hidden" name="type" value={initialType} /></label>
            : <label>Type<select name="type" defaultValue={initialType}>
              {Object.entries(projectTypes).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select></label>}
      </div>
      <div className="field-pair">
        <label>Default image model
          <select value={baseImageModel} onChange={(event) => setBaseImageModel(event.target.value)}>
            <ImageModelOptions models={imageModels} />
          </select>
        </label>
        {project ? (
          <label>Default video model
            <input value={lockedVideoModelLabel} readOnly />
          </label>
        ) : (
          <label>Default video model
            <select value={baseVideoModel} onChange={(event) => setBaseVideoModel(event.target.value)}>
              {videoModels.length
                ? videoModels.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)
                : <option value={baseVideoModel}>{baseVideoModel}</option>}
            </select>
          </label>
        )}
      </div>
      {!project && (
        <div className="field-pair">
          <label>Video aspect ratio
            <select required value={videoAspectRatio} onChange={(event) => setVideoAspectRatio(event.target.value)}>
              <option value="" disabled>Choose aspect ratio</option>
              <option value="16:9">16:9 (Landscape)</option>
              <option value="9:16">9:16 (Portrait)</option>
              <option value="1:1">1:1 (Square)</option>
            </select>
          </label>
        </div>
      )}
      <div className="field-pair">
        <label>Visual Handbook
          <select value={visualHandbookId} onChange={(event) => {
            const nextId = event.target.value
            setVisualHandbookId(nextId)
            if (nextId === 'custom') setCustomVisualOpen(true)
          }}>
            {visualOptions.length ? visualOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>) : <option value={visualHandbookId}>{visualHandbookId}</option>}
          </select>
          {selectedVisual?.summary && <span className="handbook-hint">{selectedVisual.summary}</span>}
          {visualHandbookId !== 'custom' && (
            <button type="button" className="handbook-toggle" onClick={() => setCustomVisualOpen((open) => !open)}>
              {customVisualOpen ? 'Use preset default' : 'Customize instructions'}
            </button>
          )}
        </label>
        <label>Director’s Handbook
          <select value={directorsHandbookId} onChange={(event) => {
            const nextId = event.target.value
            setDirectorsHandbookId(nextId)
            if (nextId === 'custom') setCustomDirectorOpen(true)
          }}>
            {directorOptions.length ? directorOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>) : <option value={directorsHandbookId}>{directorsHandbookId}</option>}
          </select>
          {selectedDirector?.summary && <span className="handbook-hint">{selectedDirector.summary}</span>}
          {directorsHandbookId !== 'custom' && (
            <button type="button" className="handbook-toggle" onClick={() => setCustomDirectorOpen((open) => !open)}>
              {customDirectorOpen ? 'Use preset default' : 'Customize instructions'}
            </button>
          )}
        </label>
      </div>
      {(customVisualOpen || visualHandbookId === 'custom') && (
        <label>Visual Handbook instructions <span className="optional">(optional override)</span>
          <textarea maxLength={4000} rows={3} value={visualHandbook} onChange={(event) => setVisualHandbook(event.target.value)} placeholder={selectedVisual?.instructions || 'Describe the project-wide visual style, lighting, color grade, and rendering look…'} />
        </label>
      )}
      {(customDirectorOpen || directorsHandbookId === 'custom') && (
        <label>Director’s Handbook instructions <span className="optional">(optional override)</span>
          <textarea maxLength={4000} rows={3} value={directorsHandbook} onChange={(event) => setDirectorsHandbook(event.target.value)} placeholder={selectedDirector?.instructions || 'Describe the overall flow of directive decisions, pacing, camera intent, and storyboard approach…'} />
        </label>
      )}
      <label>Description <span className="optional">(optional)</span><textarea name="description" maxLength={1000} rows={4} defaultValue={project?.description} placeholder="What is this production about?" /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions">
        <button className="button button-outline" type="button" disabled={saving} onClick={onCancel}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : project ? 'Save changes' : 'Create project'}</button>
      </div>
    </form>
  )
}

function ProjectDialog({ user, project, close, save, initialType, lockType = false, simplified = false }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(values) {
    setSaving(true)
    setError('')
    try {
      await save(values)
    } catch (error) {
      setError(error.message)
      setSaving(false)
    }
  }

  return (
    <Modal title={project ? 'Edit project' : 'New project'} close={close} busy={saving}>
      <ProjectForm initialType={initialType} lockType={lockType} simplified={simplified} user={user} project={project} saving={saving} error={error} onSubmit={submit} onCancel={close} />
    </Modal>
  )
}

function ProjectCard({ project }) {
  return (
    <Link className="pl-card" to={projectUrl(project)}>
      <div className={`pl-cover cover-${formats.indexOf(project.format)}`}>
        <Clapperboard size={26} strokeWidth={1.4} aria-hidden="true" />
        <span className="pl-cover-badge">{project.access === 'owned' ? 'Owned' : 'Shared'}</span>
      </div>
      <div className="pl-card-body">
        <h2>{project.title}</h2>
        <p>{project.format} <span aria-hidden="true">·</span> {projectTypes[project.type] ?? projectTypes['video-production']}</p>
        <div className="pl-card-meta">
          <span>{project.access === 'owned' ? 'You' : project.ownerName}</span>
          <span>{date.format(new Date(project.updatedAt))}</span>
        </div>
      </div>
    </Link>
  )
}

export function Projects({ independent = false }) {
  const { user, profile } = useOutletContext()
  const independentOnly = Boolean(profile?.independentOnly)
  const resource = useResource(user, '/projects')
  const templatesRes = useResource(user, !independent && !independentOnly ? '/templates/projects' : null)
  const navigate = useNavigate()
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [templateBusy, setTemplateBusy] = useState('')
  const projects = resource.data || []
  const search = query.trim().toLowerCase()
  const globalSearch = useResource(user, search.length >= 2 && !independent && !independentOnly ? `/search?q=${encodeURIComponent(query.trim())}` : null)
  const visible = projects.filter((project) =>
    (!(independent || independentOnly) || project.type === 'independent') && (filter === 'all' || project.access === filter) && project.title.toLowerCase().includes(search),
  )

  async function startFromTemplate(template) {
    setTemplateBusy(template.id)
    try {
      const project = await api(user, '/projects', {
        method: 'POST',
        body: {
          title: template.title,
          description: template.description,
          type: template.type || 'complete',
          videoAspectRatio: template.outputSettings.aspectRatio,
          outputSettings: template.outputSettings,
        },
      })
      await api(user, `/projects/${encodeURIComponent(project.id)}/sections/script-management`, {
        method: 'POST',
        body: { name: 'Episode 1', scriptNumber: 1, content: template.scriptSample },
      })
      toast.success(`Created project from "${template.title}" template (0 credits used).`)
      navigate(projectUrl(project))
    } catch (err) {
      toast.error('Could not create from template', { description: err.message })
    } finally {
      setTemplateBusy('')
    }
  }

  if (independentOnly && !independent) {
    return <Navigate to={profile?.role === 'researcher' && profile?.microdramaResearchEnabled ? '/app/research' : '/app/independent-videos'} replace />
  }

  async function create(values) {
    const project = await api(user, '/projects', { method: 'POST', body: values })
    setCreating(false)
    navigate(projectUrl(project))
  }

  return (
    <section className="pl-page" aria-labelledby="pl-title">
      <header className="asset-studio-topbar">
        <div className="asset-studio-row-main">
          <div className="asset-studio-title">
            <h1 id="pl-title">{independent ? 'Independent videos' : 'Projects'}</h1>
            {resource.data && <span className="asset-studio-count">{visible.length}</span>}
          </div>
          <div className="asset-studio-actions">
            <label className="asset-studio-search">
              <Search size={14} aria-hidden="true" />
              <input aria-label="Search projects" placeholder="Search projects…" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <button className="vw-generate-btn asset-primary-btn" type="button" onClick={() => setCreating(true)}>
              <Plus size={14} aria-hidden="true" />
              <span>New project</span>
            </button>
          </div>
        </div>
        <div className="asset-studio-row-sub">
          <div className="asset-studio-tabs" role="group" aria-label="Filter by project access">
            {[['all', 'All projects'], ['owned', 'Owned by me'], ['shared', 'Shared with me']].map(([value, label]) => (
              <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>
            ))}
          </div>
        </div>
      </header>

      <div className="pl-scroll">
        {search.length >= 2 && globalSearch.data && (globalSearch.data.scripts.length > 0 || globalSearch.data.assets.length > 0) && (
          <section className="po-card" aria-label="Workspace search matches" style={{ marginBottom: 14, padding: 12 }}>
            <strong style={{ fontSize: 13 }}>Matching scripts &amp; assets for “{query.trim()}”</strong>
            <ul className="p2-list" style={{ marginTop: 6 }}>
              {globalSearch.data.scripts.slice(0, 8).map((s) => (
                <li key={`s-${s.id}`}><Link to={`/app/project/video-production?projectId=${encodeURIComponent(s.projectId)}&episodeId=${encodeURIComponent(s.id)}`}>Script EP {s.scriptNumber}: <strong>{s.name}</strong></Link> <span className="p2-muted">({s.projectTitle})</span></li>
              ))}
              {globalSearch.data.assets.slice(0, 8).map((a) => (
                <li key={`a-${a.id}`}><Link to={`/app/project/asset-center?projectId=${encodeURIComponent(a.projectId)}`}>Asset ({a.type}): <strong>{a.name}</strong></Link> <span className="p2-muted">({a.projectTitle})</span></li>
              ))}
            </ul>
          </section>
        )}
        {!independent && !independentOnly && !search && templatesRes.data?.templates?.length > 0 && (
          <section className="po-card" aria-label="Starter templates" style={{ marginBottom: 14, padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <strong style={{ fontSize: 13 }}>Starter templates (0 credits to create)</strong>
              <span className="p2-muted" style={{ fontSize: 12 }}>Includes output contract &amp; sample timed script</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
              {templatesRes.data.templates.map((tpl) => (
                <article key={tpl.id} className="p2-mode-card">
                  <div className="p2-mode-head">
                    <strong>{tpl.title}</strong>
                    <span className="po-value-pill">{tpl.outputSettings.aspectRatio} · {tpl.outputSettings.resolution}</span>
                  </div>
                  <p style={{ fontSize: 12 }}>{tpl.description}</p>
                  <button
                    type="button"
                    className="vw-pill-btn is-accent-tint"
                    disabled={Boolean(templateBusy)}
                    onClick={() => void startFromTemplate(tpl)}
                  >
                    {templateBusy === tpl.id ? 'Creating…' : `Use template · prep est. ~${tpl.estimatedPrepCredits} cr`}
                  </button>
                </article>
              ))}
            </div>
          </section>
        )}
        {!resource.data ? <Feedback resource={resource} loading="Loading projects…" /> : visible.length ? (
          <div className="pl-grid">{visible.map((project) => <ProjectCard project={project} key={project.id} />)}</div>
        ) : (
          <div className="empty section-empty asset-empty">
            <span className="empty-icon"><FolderOpen size={24} strokeWidth={1.4} /></span>
            <h2>{search ? 'No matching projects' : filter === 'shared' ? 'No shared projects yet' : 'No projects yet'}</h2>
            <p>{search ? 'Try a different project name.' : filter === 'shared' ? 'Projects will appear here when someone shares them with you.' : 'Create a project to start organizing your production.'}</p>
            {!search && filter !== 'shared' && (
              <button className="vw-pill-btn is-accent-tint" type="button" onClick={() => setCreating(true)}>
                <Plus size={14} /> Create a project
              </button>
            )}
          </div>
        )}
      </div>

      {creating && <ProjectDialog initialType={independent || independentOnly ? 'independent' : 'video-production'} lockType={independentOnly} simplified={independent || independentOnly} user={user} close={() => setCreating(false)} save={create} />}
    </section>
  )
}

function MemberRoleSelect({ label, value, disabled, onChange }) {
  return (
    <select className="po-member-role" aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="viewer">Viewer</option>
      <option value="editor">Editor</option>
    </select>
  )
}

function Sharing({ user, project }) {
  const route = `/projects/${project.id}/members`
  const members = useResource(user, route)
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState('viewer')

  async function change(method, member, nextRole) {
    if (busy) return
    setBusy(true)
    try {
      const updated = await api(user, member ? `${route}/${encodeURIComponent(member.id)}` : route, {
        method,
        body: method === 'POST' ? { email, role } : method === 'PATCH' ? { role: nextRole } : undefined,
      })
      if (method === 'DELETE') {
        members.setData((list) => list.filter((item) => item.id !== member.id))
        toast.success(`Removed ${member.name} from the project`)
      } else {
        members.setData(updated)
        if (method === 'POST') {
          setEmail('')
          setRole('viewer')
          toast.success(`Shared ${project.title} with ${email}`)
        } else {
          toast.success(`Updated access for ${member.name}`)
        }
      }
    } catch (error) {
      toast.error('Could not update project access', { description: error.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="po-card" aria-labelledby="share-heading">
      <header className="po-card-head">
        <h2 id="share-heading"><Users size={15} aria-hidden="true" /> Project access</h2>
        {members.data && <span className="asset-studio-count">{members.data.length}</span>}
      </header>
      <p className="po-card-desc">Editors can make changes. Viewers can open and review the project. Collaborators must sign in with Google first.</p>
      <form className="po-share-form" onSubmit={(event) => { event.preventDefault(); void change('POST') }}>
        <label className="visually-hidden" htmlFor="share-email">Collaborator’s Google email</label>
        <input id="share-email" disabled={busy} type="email" placeholder="collaborator@email.com" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} />
        <MemberRoleSelect label="New collaborator access" value={role} disabled={busy} onChange={setRole} />
        <button className="vw-generate-btn asset-primary-btn" type="submit" disabled={busy}><Plus size={14} /> Share</button>
      </form>
      {!members.data ? <Feedback resource={members} loading="Loading collaborators…" /> : members.data.length ? (
        <ul className="po-member-list">
          {members.data.map((member) => <li key={member.id}>
            <Avatar name={member.name} />
            <span className="person"><strong>{member.name}</strong><span>{member.email}</span></span>
            <MemberRoleSelect label={`Access for ${member.email}`} value={member.role} disabled={busy} onChange={(value) => change('PATCH', member, value)} />
            <button className="vw-pill-btn asset-delete-pill" type="button" aria-label={`Remove ${member.name}`} disabled={busy} onClick={() => change('DELETE', member)}>Remove</button>
          </li>)}
        </ul>
      ) : <p className="po-empty-note">Only you have access right now.</p>}
    </section>
  )
}

export function ProjectDetails() {
  const [params] = useSearchParams()
  const projectId = params.get('projectId')
  if (!projectId) return <Navigate to="/app" replace />
  return <ProjectView key={projectId} projectId={projectId} />
}

function ProjectView({ projectId }) {
  const { user, profile, leave, refreshProfile } = useOutletContext()
  const location = useLocation()
  const [sidebarExpanded, setSidebarExpanded] = useState(true)
  const route = `/projects/${encodeURIComponent(projectId)}`
  const resource = useResource(user, route)
  const project = resource.data
  const reloadProject = resource.reload

  useEffect(() => {
    const onUpdated = (event) => {
      if (!event?.detail?.projectId || event.detail.projectId === projectId) reloadProject()
    }
    window.addEventListener('sparkle:project-updated', onUpdated)
    return () => window.removeEventListener('sparkle:project-updated', onUpdated)
  }, [projectId, reloadProject])
  const independentOnly = Boolean(profile?.independentOnly)
  const backRoute = independentOnly ? '/app/independent-videos' : '/app'
  const backLabel = independentOnly ? 'Independent videos' : 'All projects'
  const projectPath = '/app/project'
  const projectQuery = `?projectId=${encodeURIComponent(projectId)}`

  if (!project) return (
    <div>
      <Link className="back-link" to={backRoute}><ChevronLeft size={18} /> {backLabel}</Link>
      <Feedback resource={resource} loading="Loading project…" />
    </div>
  )

  if (independentOnly && project.type !== 'independent') {
    return <Navigate to={profile?.role === 'researcher' && profile?.microdramaResearchEnabled ? '/app/research' : '/app/independent-videos'} replace />
  }
  if (
    independentOnly
    && location.pathname !== '/app/project'
    && location.pathname !== '/app/project/independent-videos'
  ) {
    return <Navigate to={`${projectPath}/independent-videos${projectQuery}`} replace />
  }

  return (
    <div className={`project-layout${sidebarExpanded ? '' : ' is-sidebar-collapsed'}`}>
      <nav className={`project-sidebar${sidebarExpanded ? '' : ' is-collapsed'}`} aria-label="Project pages">
        <div className="sidebar-brand-row">
          <Brand to={backRoute} />
          <button className="project-sidebar-toggle" type="button" aria-label={sidebarExpanded ? 'Collapse project sidebar' : 'Expand project sidebar'} aria-expanded={sidebarExpanded} title={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'} onClick={() => setSidebarExpanded((expanded) => !expanded)}>
            {sidebarExpanded ? <PanelLeftClose size={15} aria-hidden="true" /> : <PanelLeftOpen size={15} aria-hidden="true" />}
          </button>
        </div>
        <div className="sidebar-nav-group">
          <Link className="project-back" to={backRoute} title={backLabel}><ChevronLeft size={14} aria-hidden="true" /><span className="project-sidebar-label">{backLabel}</span></Link>
        </div>
        <div className="sidebar-nav-group">
          <span className="sidebar-section-label project-sidebar-label">Project</span>
          <NavLink to={`${projectPath}${projectQuery}`} end title="Overview"><LayoutGrid size={15} aria-hidden="true" /><span className="project-sidebar-label">Overview</span></NavLink>
          {project.type === 'independent' && <NavLink to={`${projectPath}/independent-videos${projectQuery}`} title="Generations"><Film size={15} /><span className="project-sidebar-label">Generations</span></NavLink>}
          {!independentOnly && project.type === 'complete' && <NavLink to={`${projectPath}/script-assistant${projectQuery}`} title="Script assistant"><Clapperboard size={15} /><span className="project-sidebar-label">Script assistant</span></NavLink>}
          {!independentOnly && project.type !== 'independent' && projectPages.map(({ path, title, Icon }) => (
            <NavLink key={path} to={`${projectPath}/${path}${projectQuery}`} title={title}><Icon size={15} aria-hidden="true" /><span className="project-sidebar-label">{title}</span></NavLink>
          ))}
        </div>
        {profile.microdramaResearchEnabled && <div className="sidebar-nav-group"><NavLink to="/app/research" title="Research"><Search size={15}/><span className="project-sidebar-label">Research</span></NavLink></div>}
        {profile.role === 'admin' && (
          <div className="sidebar-nav-group">
            <span className="sidebar-section-label project-sidebar-label">Admin</span>
            <NavLink to="/app/admin/billing" title="Billing admin"><Coins size={15} aria-hidden="true" /><span className="project-sidebar-label">Billing admin</span></NavLink>
            <NavLink to="/app/team" title="Team"><Shield size={15} aria-hidden="true" /><span className="project-sidebar-label">Team</span></NavLink>
            <NavLink to="/app/handbooks" title="Handbooks"><BookOpen size={15} aria-hidden="true" /><span className="project-sidebar-label">Handbooks</span></NavLink>
          </div>
        )}
        <MobileNavigation label="Project page" options={[
          { label: backLabel, to: backRoute },
          { label: 'Overview', to: projectPath + projectQuery },
          ...(project.type === 'independent' ? [{ label: 'Generations', to: projectPath + '/independent-videos' + projectQuery }] : []),
          ...(!independentOnly && project.type === 'complete' ? [{ label: 'Script assistant', to: projectPath + '/script-assistant' + projectQuery }] : []),
          ...(!independentOnly && project.type !== 'independent' ? projectPages.map(({ path, title }) => ({ label: title, to: projectPath + '/' + path + projectQuery })) : []),
          { label: 'Billing & credits', to: '/app/billing' },
          ...(profile.microdramaResearchEnabled ? [{ label: 'Research', to: '/app/research' }] : []),
          ...(profile.role === 'admin' ? [{ label: 'Billing admin', to: '/app/admin/billing' }, { label: 'Team', to: '/app/team' }, { label: 'Handbooks', to: '/app/handbooks' }] : []),
        ]} />
        <div className="sidebar-credit-slot"><CreditBadge compact={!sidebarExpanded} /></div>
        <SidebarAccount user={user} profile={profile} leave={leave} />
      </nav>
      <div className="project-page">
        <Suspense fallback={<p className="feedback" role="status">Loading project page…</p>}>
          <Outlet context={{ user, profile, project, reloadProject: resource.reload, setProject: resource.setData, refreshProfile }} />
        </Suspense>
      </div>
    </div>
  )
}

function OutputSettingsDialog({ user, project, videoModels, close, onSaved }) {
  const initialModel = project.baseVideoModel || videoModels[0]?.id || 'seedance-2.0'
  const [aspectRatio, setAspectRatio] = useState(project.videoAspectRatio || '16:9')
  const [videoModelId, setVideoModelId] = useState(initialModel)
  const [resolution, setResolution] = useState(project.outputResolution || '')
  const [targetDurationSeconds, setTargetDurationSeconds] = useState(project.targetDurationMs ? String(Math.round(project.targetDurationMs / 1000)) : '')
  const [durationLocked, setDurationLocked] = useState(Boolean(project.durationLocked))
  const [language, setLanguage] = useState(project.outputLanguage || '')
  const [audioMode, setAudioMode] = useState(project.outputAudioMode || 'generated')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const selectedModel = videoModels.find((m) => m.id === videoModelId)
  const allowedResolutions = selectedModel?.resolutions ?? ['480p', '720p', '1080p']

  async function submit(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const result = await api(user, `/projects/${encodeURIComponent(project.id)}/output-settings`, {
        method: 'PATCH',
        body: {
          revision: project.outputRevision || 1,
          aspectRatio,
          videoModelId,
          resolution: resolution || null,
          durationLocked: Boolean(targetDurationSeconds.trim() && durationLocked),
          targetDurationSeconds: targetDurationSeconds.trim() ? Number(targetDurationSeconds) : null,
          language: language.trim() || null,
          audioMode: selectedModel?.audioRequired ? 'generated' : audioMode,
        },
      })
      onSaved(result)
      if (result.impact?.recompilationRecommended) {
        toast.info('Output settings updated', { description: 'Review panels and quotes before rendering. Previous takes are retained.' })
      } else {
        toast.success('Output settings saved')
      }
    } catch (err) {
      setError(err.message)
      setSaving(false)
    }
  }

  return (
    <Modal title="Output settings" close={close} busy={saving}>
      <form className="project-form" onSubmit={submit}>
        {project.outputNeedsReview && (
          <p className="form-error" role="status">Confirm the aspect ratio and render settings before starting new video renders.</p>
        )}
        <div className="field-pair">
          <label>Aspect ratio
            <select required value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)}>
              <option value="16:9">16:9 (Landscape)</option>
              <option value="9:16">9:16 (Portrait)</option>
              <option value="1:1">1:1 (Square)</option>
            </select>
          </label>
          <label>Video model
            <select value={videoModelId} onChange={(e) => {
              const nextId = e.target.value
              setVideoModelId(nextId)
              const nextModel = videoModels.find((m) => m.id === nextId)
              if (nextModel && resolution && !nextModel.resolutions.includes(resolution)) setResolution('')
              if (nextModel?.audioRequired) setAudioMode('generated')
            }}>
              {videoModels.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
        </div>
        <div className="field-pair">
          <label>Default resolution
            <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
              <option value="">Auto (model default)</option>
              {allowedResolutions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
          <label>Preferred runtime (seconds) <span className="optional">(optional)</span>
            <input type="number" min={1} max={3600} step={1} value={targetDurationSeconds} onChange={(e) => setTargetDurationSeconds(e.target.value)} placeholder="e.g. 90" />
          </label>
        </div>
        <label className="duration-lock">
          <input type="checkbox" checked={durationLocked && Boolean(targetDurationSeconds)} disabled={!targetDurationSeconds}
            onChange={(event) => setDurationLocked(event.target.checked)} />
          Lock storyboard to this duration
        </label>
        <div className="field-pair">
          <label>Language <span className="optional">(optional)</span>
            <input maxLength={64} value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="e.g. English" />
          </label>
          <label>Audio mode
            <select value={selectedModel?.audioRequired ? 'generated' : audioMode} disabled={Boolean(selectedModel?.audioRequired)} onChange={(e) => setAudioMode(e.target.value)}>
              <option value="generated">Generated audio</option>
              <option value="silent">Silent</option>
            </select>
          </label>
        </div>
        <p className="handbook-hint">Changing aspect ratio, model, or resolution marks downstream groups and quotes for review while retaining all previous takes.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions">
          <button className="button button-outline" type="button" disabled={saving} onClick={close}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save output settings'}</button>
        </div>
      </form>
    </Modal>
  )
}

export function ProjectOverview() {
  const { user, profile, project, setProject } = useOutletContext()
  const isIndependent = project.type === 'independent'
  const independentOnly = Boolean(profile?.independentOnly)
  const handbooks = useResource(user, isIndependent ? null : '/handbooks')
  const imageOptionsResource = useResource(user, isIndependent ? null : '/image-options')
  const videoOptionsResource = useResource(user, isIndependent ? null : '/video-options')
  const [selectedTab, setSelectedTab] = useSessionDraft(user, project.id + ':overview-section', 'overview')
  const activeTab = isIndependent || !studioOverviewTabs.some(([id]) => id === selectedTab) ? 'overview' : selectedTab
  const overviewScroll = useRef(null)
  function selectTab(next) {
    setSelectedTab(next)
    if (overviewScroll.current) overviewScroll.current.scrollTop = 0
  }
  const [editing, setEditing] = useState(false)
  const [editingOutput, setEditingOutput] = useState(false)

  const visualLabel = handbooks.data?.visualHandbooks?.find((item) => item.id === project.visualHandbookId)?.name ?? (handbooks.loading ? 'Loading…' : project.visualHandbookId ?? 'US Drama')
  const directorLabel = handbooks.data?.directorsHandbooks?.find((item) => item.id === project.directorsHandbookId)?.name ?? (handbooks.loading ? 'Loading…' : project.directorsHandbookId ?? 'Classical Drama')
  const imageModelLabel = (imageOptionsResource.data?.models ?? defaultImageModels).find((item) => item.id === project.baseImageModel)?.name ?? project.baseImageModel ?? defaultImageModels[0].name
  const videoModelLabel = videoOptionsResource.data?.models?.find((item) => item.id === project.baseVideoModel)?.name ?? (videoOptionsResource.loading ? 'Loading…' : project.baseVideoModel ?? 'Seedance 2.0')
  const showSharing = project.canShare && !independentOnly

  async function save(values) {
    const updated = await api(user, `/projects/${encodeURIComponent(project.id)}`, { method: 'PATCH', body: values })
    setProject(updated)
    setEditing(false)
  }

  return (
    <section className="po-page" aria-labelledby="po-title">
      <header className="asset-studio-topbar">
        <div className="asset-studio-row-main">
          <div className="po-title-group">
            <span className="po-format-badge">
              <Film size={12} aria-hidden="true" /> {isIndependent ? 'Independent' : project.format}
            </span>
            <h1 id="po-title">{project.title}</h1>
            <span className="asset-studio-count">{project.access === 'owned' ? 'Owned by you' : `Shared by ${project.ownerName}`}</span>
          </div>
          <div className="asset-studio-actions">
            {(
              <Link className="vw-generate-btn asset-primary-btn" to={`/app/project/${isIndependent ? 'independent-videos' : 'video-production'}?projectId=${encodeURIComponent(project.id)}`}>
                <Film size={14} aria-hidden="true" />
                <span>{isIndependent ? 'Open studio' : 'Open production'}</span>
              </Link>
            )}
            {project.canEdit && (
              <button className="vw-pill-btn" type="button" onClick={() => setEditing(true)}>Edit project</button>
            )}
          </div>
        </div>
        {!isIndependent && <ProjectOverviewTabs tab={activeTab} setTab={selectTab} />}
      </header>

      <div className="po-scroll project-overview-scroll" ref={overviewScroll}>
        {activeTab === 'overview' ? (
        <div className={`po-grid${showSharing ? '' : ' is-single'}`} id="project-studio-panel" role={!isIndependent ? 'tabpanel' : undefined} aria-labelledby={!isIndependent ? 'project-studio-tab-overview' : undefined}>
          <div className="po-main-col">
            <section className="po-card" aria-labelledby="po-desc-heading">
              <header className="po-card-head">
                <h2 id="po-desc-heading">Overview</h2>
              </header>
              <p className="po-description">{project.description || 'No description yet.'}</p>
            </section>

            <section className="po-card" aria-labelledby="po-config-heading">
              <header className="po-card-head">
                <h2 id="po-config-heading">{isIndependent ? 'Project details' : 'Configuration'}</h2>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {!isIndependent && project.canEdit && (
                    <button className="vw-pill-btn" type="button" onClick={() => setEditingOutput(true)}>
                      {project.outputNeedsReview ? 'Review output settings' : 'Output settings'}
                    </button>
                  )}
                  <span className="po-updated">Updated {date.format(new Date(project.updatedAt))}</span>
                </div>
              </header>
              {isIndependent ? (
                <dl className="po-facts">
                  <div><dt>Type</dt><dd>Independent</dd></div>
                  <div><dt>Created</dt><dd>{date.format(new Date(project.createdAt))}</dd></div>
                  <div><dt>Last updated</dt><dd>{date.format(new Date(project.updatedAt))}</dd></div>
                </dl>
              ) : (
                <>
                  {project.outputNeedsReview && (
                    <p className="form-error" role="status" style={{ marginBottom: 10 }}>
                      Output settings need review — confirm aspect ratio and resolution before rendering new video takes.
                    </p>
                  )}
                  <dl className="po-facts">
                    <div><dt>Type</dt><dd>{projectTypes[project.type] ?? projectTypes['video-production']}</dd></div>
                    <div><dt>Video aspect ratio</dt><dd><span className="po-value-pill">{project.videoAspectRatio}</span></dd></div>
                    <div><dt>Default resolution</dt><dd>{project.outputResolution || 'Auto'}</dd></div>
                    <div><dt>{project.durationLocked ? 'Locked runtime' : 'Preferred runtime'}</dt><dd>{project.targetDurationMs ? `${Math.round(project.targetDurationMs / 1000)}s` : 'Not set'}</dd></div>
                    <div><dt>Language / Audio</dt><dd>{project.outputLanguage || 'Auto'} · {project.outputAudioMode === 'silent' ? 'Silent' : 'Generated audio'}</dd></div>
                    <div><dt>Default image model</dt><dd>{imageModelLabel}</dd></div>
                    <div><dt>Default video model</dt><dd>{videoModelLabel}</dd></div>
                    <div><dt>Visual Handbook</dt><dd>{visualLabel}{project.visualHandbook && <span className="po-custom-badge">Customized</span>}</dd></div>
                    <div><dt>Director’s Handbook</dt><dd>{directorLabel}{project.directorsHandbook && <span className="po-custom-badge">Customized</span>}</dd></div>
                  </dl>
                </>
              )}
            </section>

          </div>

          {(showSharing || !isIndependent) && <div className="po-side-col">
            {!isIndependent && <ProjectProgressSummary user={user} project={project} openTab={selectTab} />}
            {showSharing && <Sharing user={user} project={project} />}
          </div>}
        </div>
        ) : <ProjectStudioPanels user={user} project={project} tab={activeTab} />}
      </div>

      {editing && (
        <ProjectDialog
          initialType={project.type}
          simplified={isIndependent}
          user={user}
          project={project}
          close={() => setEditing(false)}
          save={save}
        />
      )}
      {editingOutput && (
        <OutputSettingsDialog
          user={user}
          project={project}
          videoModels={videoOptionsResource.data?.models ?? [{ id: project.baseVideoModel || 'seedance-2.0', name: videoModelLabel, resolutions: ['480p', '720p', '1080p'] }]}
          close={() => setEditingOutput(false)}
          onSaved={({ project: updated }) => { setProject(updated); setEditingOutput(false) }}
        />
      )}
    </section>
  )
}

export function Team() {
  const { user, profile } = useOutletContext()
  const isAdmin = profile.role === 'admin'
  const resource = useResource(user, isAdmin ? '/admin/users' : null)
  const [change, setChange] = useState(null)
  const [error, setError] = useState('')

  async function update(person, role) {
    setChange(person.id)
    setError('')
    const previousUsers = resource.data
    resource.setData((list = []) => list.map((item) => item.id === person.id ? { ...item, role } : item))
    try {
      const updated = await api(user, `/admin/users/${encodeURIComponent(person.id)}`, { method: 'PATCH', body: { role } })
      if (updated?.id) resource.setData((list = []) => list.map((item) => item.id === updated.id ? updated : item))
    } catch (error) {
      resource.setData(previousUsers)
      setError(error.message)
    } finally {
      setChange(null)
    }
  }

  if (!isAdmin) return <Navigate to="/app" replace />
  return (
    <>
      <div className="app-title"><div><h1>Team</h1><p>Manage workspace roles for people who have signed in. Researchers can use Research; production access depends on their existing plan.</p></div></div>
      <section className="surface team-surface" aria-label="Workspace members">
        {error && <p className="form-error" role="alert">{error}</p>}
        {!resource.data ? <Feedback resource={resource} loading="Loading team…" /> : (
          <ul className="person-list">
            {resource.data.map((person) => (
              <li key={person.id}>
                <Avatar name={person.name} />
                <span className="person"><strong>{person.name}{person.id === profile.id ? ' (you)' : ''}</strong><span>{person.email}</span></span>
                <select aria-label={`Role for ${person.name}`} value={person.role} disabled={person.id === profile.id || change !== null} onChange={(event) => update(person, event.target.value)}>
                  {roles.map((role) => <option value={role} key={role}>{role[0].toUpperCase() + role.slice(1)}</option>)}
                </select>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
