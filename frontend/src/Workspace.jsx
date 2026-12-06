import { Suspense, useEffect, useState } from 'react'
import { ChevronLeft, Clapperboard, Film, FolderOpen, LayoutGrid, LogOut, PanelLeftClose, PanelLeftOpen, Plus, Search, Shield, Users } from 'lucide-react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api, useAuth } from './auth'
import { Brand } from './Landing'
import { projectPages } from './ProjectSections'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'

const formats = ['Feature film', 'Short film', 'Series', 'Documentary', 'Other']
const stages = ['Development', 'Pre-production', 'Production', 'Post-production', 'Complete']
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
            {profile.data?.role === 'admin' && <NavLink to="/app/team"><Shield size={17} /> Team</NavLink>}
          <SidebarAccount user={user} profile={profile.data} leave={leave} />
      </nav>}
      <main className={`app-main page-width${projectView ? '' : ' has-workspace-sidebar'}`}>
        {signOutError && <p className="form-error" role="alert">{signOutError}</p>}
        {profile.data ? <Outlet context={{ user, profile: profile.data, leave }} /> : <Feedback resource={profile} loading="Opening your workspace…" />}
      </main>
    </div>
  )
}

function ProjectForm({ project, saving, error, onSubmit, onCancel }) {
  function submit(event) {
    event.preventDefault()
    onSubmit(Object.fromEntries(new FormData(event.currentTarget)))
  }
  return (
    <form className="project-form" onSubmit={submit}>
      <label>Project name<input name="title" required maxLength={120} defaultValue={project?.title} placeholder="Enter a project name" /></label>
      <div className="field-pair">
        <label>Format<select name="format" defaultValue={project?.format || formats[0]}>{formats.map((format) => <option key={format}>{format}</option>)}</select></label>
        <label>Stage<select name="status" defaultValue={project?.status || stages[0]}>{stages.map((stage) => <option key={stage}>{stage}</option>)}</select></label>
      </div>
      <label>Description <span className="optional">(optional)</span><textarea name="description" maxLength={1000} rows={4} defaultValue={project?.description} placeholder="What is this production about?" /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions">
        <button className="button button-outline" type="button" disabled={saving} onClick={onCancel}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : project ? 'Save changes' : 'Create project'}</button>
      </div>
    </form>
  )
}

function ProjectDialog({ project, close, save }) {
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
      <ProjectForm project={project} saving={saving} error={error} onSubmit={submit} onCancel={close} />
    </Modal>
  )
}

function ProjectCard({ project }) {
  return (
    <Link className="project-card" to={`/app/project?projectId=${encodeURIComponent(project.id)}`}>
      <div className={`card-cover cover-${formats.indexOf(project.format)}`}>
        <Clapperboard size={36} strokeWidth={1.35} />
        <span className="badge cover-label">{project.access === 'owned' ? 'Owned by you' : 'Shared with you'}</span>
      </div>
      <div className="card-content">
        <h2>{project.title}</h2>
        <p>{project.format} <span aria-hidden="true">·</span> {project.status}</p>
        <div className="card-meta"><span>{project.access === 'owned' ? 'You' : project.ownerName}</span><span>{date.format(new Date(project.updatedAt))}</span></div>
      </div>
    </Link>
  )
}

export function Projects() {
  const { user } = useOutletContext()
  const resource = useResource(user, '/projects')
  const navigate = useNavigate()
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const projects = resource.data || []
  const search = query.trim().toLowerCase()
  const visible = projects.filter((project) =>
    (filter === 'all' || project.access === filter) && project.title.toLowerCase().includes(search),
  )

  async function create(values) {
    const project = await api(user, '/projects', { method: 'POST', body: values })
    setCreating(false)
    navigate(`/app/project?projectId=${encodeURIComponent(project.id)}`)
  }

  return (
    <>
      <div className="app-title">
        <div><h1>Projects</h1><p>Browse the productions you own and the projects shared with you.</p></div>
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
      {creating && <ProjectDialog close={() => setCreating(false)} save={create} />}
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
    try {
      await api(user, member ? `${route}/${encodeURIComponent(member.id)}` : route, {
        method,
        body: method === 'POST' ? { email } : undefined,
      })
      if (method === 'POST') setEmail('')
      members.reload()
    } catch (error) {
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
        {projectPages.map(({ path, title, Icon }) => (
          <NavLink key={path} to={`${projectPath}/${path}${projectQuery}`} title={title}><Icon size={18} aria-hidden="true" /><span className="project-sidebar-label">{title}</span></NavLink>
        ))}
        {profile.role === 'admin' && <NavLink to="/app/team" title="Team"><Shield size={18} aria-hidden="true" /><span className="project-sidebar-label">Team</span></NavLink>}
        <SidebarAccount user={user} profile={profile} leave={leave} />
      </nav>
      <div className="project-page">
        <Suspense fallback={<p className="feedback" role="status">Loading project page…</p>}>
          <Outlet context={{ user, project, reloadProject: resource.reload }} />
        </Suspense>
      </div>
    </div>
  )
}

export function ProjectOverview() {
  const { user, project, reloadProject } = useOutletContext()
  const [editing, setEditing] = useState(false)

  async function save(values) {
    await api(user, `/projects/${encodeURIComponent(project.id)}`, { method: 'PATCH', body: values })
    setEditing(false)
    reloadProject()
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
            <div><dt>Stage</dt><dd>{project.status}</dd></div>
            <div><dt>Video aspect ratio</dt><dd>{project.videoAspectRatio}</dd></div>
            <div><dt>Last updated</dt><dd>{date.format(new Date(project.updatedAt))}</dd></div>
          </dl>
        </section>
        {project.canShare && <Sharing user={user} project={project} />}
      </div>
      {editing && <ProjectDialog project={project} close={() => setEditing(false)} save={save} />}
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
    try {
      await api(user, `/admin/users/${encodeURIComponent(person.id)}`, { method: 'PATCH', body: { role } })
      resource.reload()
    } catch (error) {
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
