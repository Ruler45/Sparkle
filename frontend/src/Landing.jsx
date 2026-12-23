import { Clapperboard, Film, Folder, Layers3, LockKeyhole, Users, LayoutGrid, Plus } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from './auth'

export function Brand({ to = '/' }) {
  return (
    <Link className="brand" to={to} aria-label="Sparkle home">
      <img src="/mark.svg" alt="" width="32" height="32" />
      <span className="brand-wordmark project-sidebar-label">Sparkle</span>
    </Link>
  )
}

function GoogleMark() {
  return <svg viewBox="0 0 48 48" width="19" height="19" aria-hidden="true">
    <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.7-.4-4H24v7.6h11a9.4 9.4 0 0 1-4 6.1v5h6.5c3.8-3.5 6.1-8.7 6.1-14.7Z" />
    <path fill="#34A853" d="M24 44c5.4 0 9.9-1.8 13.5-4.8l-6.5-5a12.2 12.2 0 0 1-18.1-6.4H6.2V33A20 20 0 0 0 24 44Z" />
    <path fill="#FBBC05" d="M12.9 27.8a12 12 0 0 1 0-7.6V15H6.2a20 20 0 0 0 0 18l6.7-5.2Z" />
    <path fill="#EA4335" d="M24 11.9c3 0 5.6 1 7.7 3l5.8-5.8A19.2 19.2 0 0 0 24 4 20 20 0 0 0 6.2 15l6.7 5.2A12 12 0 0 1 24 11.9Z" />
  </svg>
}

function WorkspacePreview() {
  return (
    <figure className="preview" aria-label="Example Sparkle workspace showing three film projects">
      <figcaption className="preview-top">
        <span className="window-dots"><i /><i /><i /></span>
        <span>Sparkle Workspace</span>
        <span className="preview-tag">Preview</span>
      </figcaption>
      <div className="preview-body" aria-hidden="true">
        <div className="preview-side">
          <img src="/mark.svg" alt="" width="25" height="25" />
          <span className="preview-selected"><LayoutGrid size={15} /></span>
          <span><Users size={15} /></span>
          <span><Folder size={15} /></span>
        </div>
        <div className="preview-main">
          <div className="preview-heading">
            <span>Projects</span>
            <span className="preview-new"><Plus size={12} /> New project</span>
          </div>
          <div className="preview-feature">
            <img src="/coast-at-dusk.png" alt="" />
            <div className="preview-feature-copy">
              <span className="preview-status">PRE-PRODUCTION</span>
              <strong>The Quiet Coast</strong>
              <small>Feature film</small>
            </div>
          </div>
          <div className="preview-row">
            <div className="preview-mini"><span className="mini-icon purple"><Film size={15} /></span><span><b>After the Signal</b><small>Short film</small></span></div>
            <div className="preview-mini"><span className="mini-icon green"><Clapperboard size={15} /></span><span><b>Second Light</b><small>Series</small></span></div>
          </div>
        </div>
      </div>
    </figure>
  )
}

const features = [
  [Layers3, 'One project library', 'Find the productions you own and the ones you’ve been invited to in one place.'],
  [Users, 'Share with your crew', 'Give collaborators access to a project using their Google email.'],
  [LockKeyhole, 'Clear team roles', 'Admin, producer and writer roles define what each person can do.'],
]

export default function Landing() {
  const { user, ready, pending, error, login } = useAuth()
  const navigate = useNavigate()

  async function enterWorkspace() {
    if (user || await login()) navigate('/app')
  }

  return (
    <div className="landing">
      <header className="landing-header page-width">
        <Brand />
        <a className="landing-nav" href="#workspace">The workspace</a>
        <button className="button button-outline header-login" type="button" disabled={!ready || pending} onClick={enterWorkspace}>
          {user ? 'Open workspace' : 'Sign in'}
        </button>
      </header>
      <main>
        <section className="hero page-width">
          <div className="hero-copy">
            <p className="eyebrow"><Clapperboard size={15} /> The production workspace</p>
            <h1>Great stories.<br /><em>Better together.</em></h1>
            <p className="hero-lede">A home for your productions. Create projects, bring in your crew, and give producers and writers access to the work they share.</p>
            <button className="button button-primary google-login" type="button" onClick={enterWorkspace} disabled={!ready || pending}>
              {!user && <span className="google-mark"><GoogleMark /></span>}
              {pending ? 'Connecting to Google…' : user ? 'Open workspace' : 'Continue with Google'}
            </button>
            {error && <p className="form-error landing-error" role="alert">{error}</p>}
          </div>
          <WorkspacePreview />
        </section>
        <section className="workspace-features page-width" id="workspace" aria-label="Workspace features">
          {features.map(([Icon, title, description]) => (
            <article className="feature" key={title}>
              <span className="feature-icon"><Icon size={20} strokeWidth={1.7} /></span>
              <div><h2>{title}</h2><p>{description}</p></div>
            </article>
          ))}
        </section>
      </main>
      <footer className="landing-footer page-width"><Brand /><span>For producers and writers.</span></footer>
    </div>
  )
}
