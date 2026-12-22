import { Suspense, useEffect, useState } from 'react'
import { BookOpen, ChevronLeft, Clapperboard, Film, FolderOpen, LayoutGrid, LogOut, PanelLeftClose, PanelLeftOpen, Plus, Search, Shield, Users } from 'lucide-react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api, useAuth } from './auth'
import { Brand } from './Landing'
import { projectPages } from './ProjectSections'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'
import { defaultImageModels, ImageModelOptions } from './ImageGenerationOptions'

const formats = ['Feature film', 'Short film', 'Series', 'Documentary', 'Other']
const projectTypes = { independent: 'Independent', 'video-production': 'Video production', complete: 'Complete' }
const projectUrl = ({ id, type }) => `/app/project${type === 'independent' ? '/independent-videos' : ''}?projectId=${encodeURIComponent(id)}`
const roles = ['user', 'writer', 'producer', 'admin']
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function Avatar({ name }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => [...part][0]).join('').toUpperCase()
  return <span className="avatar" aria-hidden="true">{initials}</span>
}

function SidebarAccount({ user, profile, leave }) {
  if (!user) return null
  return <details className="sidebar-account">
    <summary title="Account"><Avatar name={user.displayName || user.email} /><span className="project-sidebar-label">{user.displayName || user.email}</span></summary>
    <div className="sidebar-account-menu">
      <strong>{user.displayName || user.email}</strong><span>{profile?.role}</span>
      <button type="button" onClick={leave}><LogOut size={16} /> Sign out</button>
    </div>
  </details>
}

export function Workspace() {
  const { user, ready, logout } = useAuth()
  const profile = useResource(user, '/me')
  const [signOutError, setSignOutError] = useState('')
  const navigate = useNavigate()
  const location = useLocation()
  const projectView = location.pathname === '/app/project' || location.pathname.startsWith('/app/project/')
  const accessDenied = profile.data?.role === 'user'

  useEffect(() => {
    if (!accessDenied) return
    navigate('/', { replace: true })
    toast.error("You don't have access to Sparkle. Please contact the Admin", {
      id: 'workspace-access-denied',
      duration: 6500,
    })
    logout().catch((error) => console.warn('Could not clear the denied sign-in session.', error))
  }, [accessDenied, logout, navigate])

  async function leave() {
    setSignOutError('')
    try {
      await logout()
      navigate('/', { replace: true })
    } catch {
      setSignOutError('Could not sign out. Try again.')
    }
  }

  if (ready && !user) return <Navigate to="/" replace />
  if (accessDenied) return null
  return (
    <div className="workspace">
      {!projectView && <nav className="workspace-sidebar" aria-label="Workspace">
          <Brand to="/app" />
            <NavLink to="/app" end><LayoutGrid size={17} /> Projects</NavLink>
            <NavLink to="/app/independent-videos"><Film size={17} /> Independent videos</NavLink>
            {profile.data?.role === 'admin' && <>
              <NavLink to="/app/team"><Shield size={17} /> Team</NavLink>
              <NavLink to="/app/handbooks"><BookOpen size={17} /> Handbooks</NavLink>
            </>}
          <SidebarAccount user={user} profile={profile.data} leave={leave} />
      </nav>}
      <main className={`app-main page-width${projectView ? '' : ' has-workspace-sidebar'}`}>
        {signOutError && <p className="form-error" role="alert">{signOutError}</p>}
        {profile.data ? <Outlet context={{ user, profile: profile.data, leave }} /> : <Feedback resource={profile} loading="Opening your workspace…" />}
      </main>
    </div>
  )
}

function ProjectForm({ initialType = 'video-production', user, project, saving, error, onSubmit, onCancel }) {
  const handbooks = useResource(user, '/handbooks')
  const imageOptionsResource = useResource(user, '/image-options')
  const videoOptionsResource = useResource(user, '/video-options')
  const visualOptions = handbooks.data?.visualHandbooks ?? []
  const directorOptions = handbooks.data?.directorsHandbooks ?? []
  const imageModels = imageOptionsResource.data?.models ?? defaultImageModels
  const videoModels = videoOptionsResource.data?.models ?? []
  const defaultImageModelId = imageOptionsResource.data?.defaultModel ?? defaultImageModels[0].id
  const defaultVideoModelId = videoOptionsResource.data?.defaultModel ?? videoModels[0]?.id ?? 'seedance-2.0'
  const [baseImageModel, setBaseImageModel] = useState(project?.baseImageModel || defaultImageModelId)
  const [baseVideoModel, setBaseVideoModel] = useState(project?.baseVideoModel || defaultVideoModelId)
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
    onSubmit({
      ...values,
      baseImageModel,
      ...(project ? {} : { baseVideoModel }),
      visualHandbookId,
      visualHandbook: customVisualOpen || visualHandbookId === 'custom' ? visualHandbook : '',
      directorsHandbookId,
      directorsHandbook: customDirectorOpen || directorsHandbookId === 'custom' ? directorsHandbook : '',
    })
  }
  return (
    <form className="project-form" onSubmit={submit}>
      <label>Project name<input name="title" required maxLength={120} defaultValue={project?.title} placeholder="Enter a project name" /></label>
      <div className="field-pair">
        <label>Format<select name="format" defaultValue={project?.format || formats[0]}>{formats.map((format) => <option key={format}>{format}</option>)}</select></label>
        {project ? <label>Type<input value={projectTypes[project.type]} readOnly /></label> : <label>Type<select name="type" defaultValue={initialType}>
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

function ProjectDialog({ user, project, close, save, initialType }) {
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
      <ProjectForm initialType={initialType} user={user} project={project} saving={saving} error={error} onSubmit={submit} onCancel={close} />
    </Modal>
  )
}

function ProjectCard({ project }) {
  return (
    <Link className="project-card" to={projectUrl(project)}>
      <div className={`card-cover cover-${formats.indexOf(project.format)}`}>
        <Clapperboard size={36} strokeWidth={1.35} />
        <span className="badge cover-label">{project.access === 'owned' ? 'Owned by you' : 'Shared with you'}</span>
      </div>
      <div className="card-content">
        <h2>{project.title}</h2>
        <p>{project.format} <span aria-hidden="true">·</span> {projectTypes[project.type] ?? projectTypes['video-production']}</p>
        <div className="card-meta"><span>{project.access === 'owned' ? 'You' : project.ownerName}</span><span>{date.format(new Date(project.updatedAt))}</span></div>
      </div>
    </Link>
  )
}

export function Projects({ independent = false }) {
  const { user } = useOutletContext()
  const resource = useResource(user, '/projects')
  const navigate = useNavigate()
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const projects = resource.data || []
  const search = query.trim().toLowerCase()
  const visible = projects.filter((project) =>
    (!independent || project.type === 'independent') && (filter === 'all' || project.access === filter) && project.title.toLowerCase().includes(search),
  )

  async function create(values) {
    const project = await api(user, '/projects', { method: 'POST', body: values })
    setCreating(false)
    navigate(projectUrl(project))
  }

  return (
    <>
      <div className="app-title">
        <div><h1>{independent ? 'Independent videos' : 'Projects'}</h1></div>
        <button className="button button-primary" type="button" onClick={() => setCreating(true)}><Plus size={18} /> New project</button>
      </div>
      <div className="project-toolbar">
        <div className="filter-list" role="group" aria-label="Filter by project access">
          {[['all', 'All projects'], ['owned', 'Owned by me'], ['shared', 'Shared with me']].map(([value, label]) => (
            <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>
          ))}
        </div>
        <label className="search"><Search size={17} aria-hidden="true" /><input aria-label="Search projects" placeholder="Search projects" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      </div>
      {!resource.data ? <Feedback resource={resource} loading="Loading projects…" /> : visible.length ? (
        <div className="project-grid">{visible.map((project) => <ProjectCard project={project} key={project.id} />)}</div>
      ) : (
        <div className="empty">
          <span className="empty-icon"><FolderOpen size={29} strokeWidth={1.5} /></span>
          <h2>{search ? 'No matching projects' : filter === 'shared' ? 'No shared projects yet' : 'No projects yet'}</h2>
          <p>{search ? 'Try a different project name.' : filter === 'shared' ? 'Projects will appear here when someone shares them with you.' : 'Create a project to start organizing your production.'}</p>
          {!search && filter !== 'shared' && <button className="button button-outline" type="button" onClick={() => setCreating(true)}><Plus size={17} /> Create a project</button>}
        </div>
      )}
      {creating && <ProjectDialog initialType={independent ? 'independent' : 'video-production'} user={user} close={() => setCreating(false)} save={create} />}
    </>
  )
}

function Sharing({ user, project }) {
  const route = `/projects/${project.id}/members`
  const members = useResource(user, route)
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')

  async function change(method, member) {
    setBusy(true)
    setError('')
    const previousMembers = members.data
    if (method === 'DELETE' && member) {
      members.setData((list = []) => list.filter((item) => item.id !== member.id))
    }
    try {
      const updated = await api(user, member ? `${route}/${encodeURIComponent(member.id)}` : route, {
        method,
        body: method === 'POST' ? { email } : undefined,
      })
      if (method === 'POST') {
        setEmail('')
        if (Array.isArray(updated)) members.setData(updated)
      }
    } catch (error) {
      members.setData(previousMembers)
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="surface" aria-labelledby="share-heading">
      <h2 id="share-heading"><Users size={19} /> Project access</h2>
      <p>Share with collaborators who have signed in to Sparkle using their Google account.</p>
      <form className="share-form" onSubmit={(event) => { event.preventDefault(); void change('POST') }}>
        <label className="visually-hidden" htmlFor="share-email">Collaborator’s Google email</label>
        <input id="share-email" type="email" placeholder="Email address" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} />
        <button className="button button-primary" type="submit" disabled={busy}><Plus size={17} /> Share</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!members.data ? <Feedback resource={members} loading="Loading collaborators…" /> : members.data.length ? (
        <ul className="person-list">
          {members.data.map((member) => <li key={member.id}>
            <Avatar name={member.name} />
            <span className="person"><strong>{member.name}</strong><span>{member.email}</span></span>
            <button className="button button-outline compact" type="button" aria-label={`Remove ${member.name}`} disabled={busy} onClick={() => change('DELETE', member)}>Remove</button>
          </li>)}
        </ul>
      ) : <p className="subtle">Only you have access right now.</p>}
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
  const { user, profile, leave } = useOutletContext()
  const [sidebarExpanded, setSidebarExpanded] = useState(true)
  const route = `/projects/${encodeURIComponent(projectId)}`
  const resource = useResource(user, route)
  const project = resource.data
  const projectPath = '/app/project'
  const projectQuery = `?projectId=${encodeURIComponent(projectId)}`

  if (!project) return (
    <div>
      <Link className="back-link" to="/app"><ChevronLeft size={18} /> All projects</Link>
      <Feedback resource={resource} loading="Loading project…" />
    </div>
  )

  return (
    <div className={`project-layout${sidebarExpanded ? '' : ' is-sidebar-collapsed'}`}>
      <nav className={`project-sidebar${sidebarExpanded ? '' : ' is-collapsed'}`} aria-label="Project pages">
        <div className="sidebar-brand"><Brand to="/app" /></div>
        <button className="project-sidebar-toggle" type="button" aria-label={sidebarExpanded ? 'Collapse project sidebar' : 'Expand project sidebar'} aria-expanded={sidebarExpanded} title={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'} onClick={() => setSidebarExpanded((expanded) => !expanded)}>
          {sidebarExpanded ? <PanelLeftClose size={18} aria-hidden="true" /> : <PanelLeftOpen size={18} aria-hidden="true" />}
        </button>
        <Link className="project-back" to="/app" title="All projects"><ChevronLeft size={18} aria-hidden="true" /><span className="project-sidebar-label">All projects</span></Link>
        <NavLink to={`${projectPath}${projectQuery}`} end title="Overview"><LayoutGrid size={18} aria-hidden="true" /><span className="project-sidebar-label">Overview</span></NavLink>
        {project.type === 'independent' && <NavLink to={`${projectPath}/independent-videos${projectQuery}`} title="Independent videos"><Film size={18} /><span className="project-sidebar-label">Independent videos</span></NavLink>}
        {project.type === 'complete' && <NavLink to={`${projectPath}/script-assistant${projectQuery}`} title="Script assistant"><Clapperboard size={18} /><span className="project-sidebar-label">Script assistant</span></NavLink>}
        {project.type !== 'independent' && projectPages.map(({ path, title, Icon }) => (
          <NavLink key={path} to={`${projectPath}/${path}${projectQuery}`} title={title}><Icon size={18} aria-hidden="true" /><span className="project-sidebar-label">{title}</span></NavLink>
        ))}
        {profile.role === 'admin' && <>
          <NavLink to="/app/team" title="Team"><Shield size={18} aria-hidden="true" /><span className="project-sidebar-label">Team</span></NavLink>
          <NavLink to="/app/handbooks" title="Handbooks"><BookOpen size={18} aria-hidden="true" /><span className="project-sidebar-label">Handbooks</span></NavLink>
        </>}
        <SidebarAccount user={user} profile={profile} leave={leave} />
      </nav>
      <div className="project-page">
        <Suspense fallback={<p className="feedback" role="status">Loading project page…</p>}>
          <Outlet context={{ user, project, reloadProject: resource.reload, setProject: resource.setData }} />
        </Suspense>
      </div>
    </div>
  )
}

export function ProjectOverview() {
  const { user, project, setProject } = useOutletContext()
  const handbooks = useResource(user, '/handbooks')
  const imageOptionsResource = useResource(user, '/image-options')
  const videoOptionsResource = useResource(user, '/video-options')
  const [editing, setEditing] = useState(false)

  const visualLabel = handbooks.data?.visualHandbooks?.find((item) => item.id === project.visualHandbookId)?.name ?? project.visualHandbookId ?? 'US Drama'
  const directorLabel = handbooks.data?.directorsHandbooks?.find((item) => item.id === project.directorsHandbookId)?.name ?? project.directorsHandbookId ?? 'Classical Drama'
  const imageModelLabel = (imageOptionsResource.data?.models ?? defaultImageModels).find((item) => item.id === project.baseImageModel)?.name ?? project.baseImageModel ?? defaultImageModels[0].name
  const videoModelLabel = videoOptionsResource.data?.models?.find((item) => item.id === project.baseVideoModel)?.name ?? project.baseVideoModel ?? 'Seedance 2.0'

  async function save(values) {
    const updated = await api(user, `/projects/${encodeURIComponent(project.id)}`, { method: 'PATCH', body: values })
    setProject(updated)
    setEditing(false)
  }

  return (
    <>
      <div className="app-title project-title">
        <div>
          <div className="detail-format"><Film size={16} aria-hidden="true" /> {project.format}</div>
          <h1>{project.title}</h1>
          <p>{project.access === 'owned' ? 'Owned by you' : `Shared by ${project.ownerName}`}</p>
        </div>
        {project.canEdit && <button className="button button-outline" type="button" onClick={() => setEditing(true)}>Edit project</button>}
      </div>
      <div className="detail-grid">
        <section className="surface">
          <h2>Overview</h2>
          <p className="description">{project.description || 'No description yet.'}</p>
          <dl className="project-facts">
            <div><dt>Type</dt><dd>{projectTypes[project.type] ?? projectTypes['video-production']}</dd></div>
            <div><dt>Video aspect ratio</dt><dd>{project.videoAspectRatio}</dd></div>
            <div><dt>Default image model</dt><dd>{imageModelLabel}</dd></div>
            <div><dt>Default video model</dt><dd>{videoModelLabel}</dd></div>
            <div><dt>Visual Handbook</dt><dd>{visualLabel}{project.visualHandbook ? ' (customized)' : ''}</dd></div>
            <div><dt>Director’s Handbook</dt><dd>{directorLabel}{project.directorsHandbook ? ' (customized)' : ''}</dd></div>
            <div><dt>Last updated</dt><dd>{date.format(new Date(project.updatedAt))}</dd></div>
          </dl>
        </section>
        {project.canShare && <Sharing user={user} project={project} />}
      </div>
      {editing && <ProjectDialog user={user} project={project} close={() => setEditing(false)} save={save} />}
    </>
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
      <div className="app-title"><div><h1>Team</h1><p>Manage workspace roles for people who have signed in.</p></div></div>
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
