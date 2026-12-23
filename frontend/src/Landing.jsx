import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Clapperboard,
  Coins,
  Film,
  Maximize2,
  Pause,
  Play,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
  Wand2,
  X,
  Zap,
} from 'lucide-react'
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
  return (
    <svg viewBox="0 0 48 48" width="19" height="19" aria-hidden="true">
      <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.7-.4-4H24v7.6h11a9.4 9.4 0 0 1-4 6.1v5h6.5c3.8-3.5 6.1-8.7 6.1-14.7Z" />
      <path fill="#34A853" d="M24 44c5.4 0 9.9-1.8 13.5-4.8l-6.5-5a12.2 12.2 0 0 1-18.1-6.4H6.2V33A20 20 0 0 0 24 44Z" />
      <path fill="#FBBC05" d="M12.9 27.8a12 12 0 0 1 0-7.6V15H6.2a20 20 0 0 0 0 18l6.7-5.2Z" />
      <path fill="#EA4335" d="M24 11.9c3 0 5.6 1 7.7 3l5.8-5.8A19.2 19.2 0 0 0 24 4 20 20 0 0 0 6.2 15l6.7 5.2A12 12 0 0 1 24 11.9Z" />
    </svg>
  )
}

const SPARKLE_AD = {
  src: '/videos/sparkle-ad.mp4',
  title: 'Sparkle Official Film',
  subtitle: 'AI cinema, directed by you.',
}

const SAMPLE_VIDEOS = [
  { id: 'sample-1', src: '/videos/sample-1.mp4', label: 'Sample 01', tag: 'Generated in Sparkle', tone: 'amber' },
  { id: 'sample-2', src: '/videos/sample-2.mp4', label: 'Sample 02', tag: 'Generated in Sparkle', tone: 'violet' },
  { id: 'sample-3', src: '/videos/sample-3.mp4', label: 'Sample 03', tag: 'Generated in Sparkle', tone: 'rose' },
  { id: 'sample-4', src: '/videos/sample-4.mp4', label: 'Sample 04', tag: 'Generated in Sparkle', tone: 'cyan' },
]

const HAPPYWAN_TIERS = [
  { res: '480p', creditsPerSec: 76, note: 'Fast drafts & social cuts' },
  { res: '720p', creditsPerSec: 151, note: 'Crisp HD storytelling', featured: true },
  { res: '1080p', creditsPerSec: 302, note: 'Full HD production polish' },
]

const HAPPYWAN_HIGHLIGHTS = [
  [Zap, 'Fast, fluid motion', 'Built for rapid iteration — test shots, camera moves, and pacing without long waits.'],
  [Film, 'Text & image to video', 'Start from a prompt alone or animate reference frames straight from your asset library.'],
  [Wand2, 'Cinema-grade control', 'Dial in duration, resolution, aspect ratio, and optional audio right in Independent Studio.'],
]

const PLATFORM_FEATURES = [
  [Clapperboard, 'Independent Studio & Pipelines', 'Jump straight into fast standalone generations, or scale up to scripts, storyboards, and full productions.', 'amber'],
  [Coins, 'Prepaid credits, zero lock-in', 'Top up once starting at ₹99 (20 credits per ₹1). Transparent per-second pricing before every render.', 'violet'],
  [Users, 'Built for solo creators & crews', 'Invite collaborators by Google email with clear admin, producer, and writer permissions.', 'cyan'],
]

function SparkleFilmPlayer({ onExpand }) {
  const videoRef = useRef(null)
  const [muted, setMuted] = useState(true)
  const [playing, setPlaying] = useState(true)

  function toggleMute(event) {
    event.stopPropagation()
    const el = videoRef.current
    if (!el) return
    el.muted = !el.muted
    setMuted(el.muted)
    if (el.paused) {
      el.play().then(() => setPlaying(true)).catch(() => {})
    }
  }

  function togglePlay(event) {
    event.stopPropagation()
    const el = videoRef.current
    if (!el) return
    if (el.paused) {
      el.play().then(() => setPlaying(true)).catch(() => {})
    } else {
      el.pause()
      setPlaying(false)
    }
  }

  return (
    <div className="lp-film-frame" onClick={() => onExpand(SPARKLE_AD)} role="button" tabIndex={0} aria-label="Watch the Sparkle official film in fullscreen" onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onExpand(SPARKLE_AD) } }}>
      <div className="lp-film-glow" aria-hidden="true" />
      <div className="lp-film-shell">
        <div className="lp-film-bar">
          <span className="window-dots"><i /><i /><i /></span>
          <span className="lp-film-badge"><Sparkles size={12} aria-hidden="true" /> Official Sparkle Ad</span>
          <span className="lp-film-live"><i /> 1080p</span>
        </div>
        <div className="lp-film-stage">
          <video
            ref={videoRef}
            src={SPARKLE_AD.src}
            autoPlay
            muted={muted}
            loop
            playsInline
            preload="auto"
          />
          <div className="lp-film-scrim" aria-hidden="true" />
          <div className="lp-film-hud">
            <div className="lp-film-meta">
              <strong>{SPARKLE_AD.title}</strong>
              <span>{SPARKLE_AD.subtitle}</span>
            </div>
            <div className="lp-film-controls">
              <button type="button" className="lp-hud-btn" onClick={togglePlay} aria-label={playing ? 'Pause ad' : 'Play ad'} title={playing ? 'Pause' : 'Play'}>
                {playing ? <Pause size={15} /> : <Play size={15} />}
              </button>
              <button type="button" className="lp-hud-btn" onClick={toggleMute} aria-label={muted ? 'Unmute ad' : 'Mute ad'} title={muted ? 'Unmute' : 'Mute'}>
                {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
              <button type="button" className="lp-hud-btn is-accent" onClick={(e) => { e.stopPropagation(); onExpand(SPARKLE_AD) }} aria-label="Expand ad" title="Watch fullscreen">
                <Maximize2 size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>
      <div className="lp-floating-chip is-top">
        <Zap size={13} aria-hidden="true" /> HappyWan from <strong>76 cr/s</strong>
      </div>
      <div className="lp-floating-chip is-bottom">
        <Coins size={13} aria-hidden="true" /> Plans start at <strong>₹99</strong>
      </div>
    </div>
  )
}

function SampleCard({ sample, onSelect }) {
  return (
    <article
      className={`lp-sample-card tone-${sample.tone}`}
      role="button"
      tabIndex={0}
      aria-label={`Watch ${sample.label} with sound`}
      onClick={() => onSelect({ src: sample.src, title: sample.label, subtitle: sample.tag })}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect({ src: sample.src, title: sample.label, subtitle: sample.tag }) } }}
    >
      <div className="lp-sample-media">
        <video
          src={sample.src}
          autoPlay
          muted
          loop
          playsInline
          preload="metadata"
        />
        <span className="lp-sample-play" aria-hidden="true">
          <Play size={18} fill="currentColor" />
        </span>
      </div>
      <div className="lp-sample-footer">
        <div>
          <strong>{sample.label}</strong>
          <span>{sample.tag}</span>
        </div>
        <span className="lp-sample-cta">
          <Volume2 size={13} aria-hidden="true" /> Watch
        </span>
      </div>
    </article>
  )
}

function VideoLightbox({ media, onClose }) {
  useEffect(() => {
    if (!media) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [media, onClose])

  if (!media) return null
  return (
    <div className="lp-lightbox" role="dialog" aria-modal="true" aria-label={media.title} onClick={onClose}>
      <div className="lp-lightbox-inner" onClick={(e) => e.stopPropagation()}>
        <div className="lp-lightbox-head">
          <div>
            <strong>{media.title}</strong>
            <span>{media.subtitle}</span>
          </div>
          <button type="button" className="lp-hud-btn" onClick={onClose} aria-label="Close video player">
            <X size={16} />
          </button>
        </div>
        <video src={media.src} controls autoPlay playsInline className="lp-lightbox-video" />
      </div>
    </div>
  )
}

export default function Landing() {
  const { user, ready, pending, error, login } = useAuth()
  const navigate = useNavigate()
  const [activeVideo, setActiveVideo] = useState(null)

  async function enterWorkspace() {
    if (user || await login()) navigate('/app')
  }

  return (
    <div className="landing lp-revamp">
      <div className="lp-ambient" aria-hidden="true">
        <span className="lp-orb is-amber" />
        <span className="lp-orb is-violet" />
        <span className="lp-orb is-rose" />
      </div>

      <header className="landing-header lp-header page-width">
        <Brand />
        <nav className="lp-nav" aria-label="Homepage sections">
          <a href="#happywan">HappyWan</a>
          <a href="#samples">Samples</a>
          <a href="#workspace">Workspace</a>
        </nav>
        <button className="button button-outline header-login" type="button" disabled={!ready || pending} onClick={enterWorkspace}>
          {user ? 'Open Sparkle' : 'Sign in'}
        </button>
      </header>

      <main>
        <section className="hero lp-hero page-width">
          <div className="hero-copy">
            <p className="eyebrow lp-eyebrow">
              <Sparkles size={14} aria-hidden="true" /> AI Video &amp; Production Studio
            </p>
            <h1>
              Turn ideas into<br />
              <span className="lp-gradient-text">cinema in seconds.</span>
            </h1>
            <p className="hero-lede lp-lede">
              Create jaw-dropping videos and images with HappyWan and leading creative models — all inside one vibrant studio with transparent prepaid credits.
            </p>
            <div className="lp-hero-actions">
              <button className="button lp-cta-primary" type="button" onClick={enterWorkspace} disabled={!ready || pending}>
                {!user && <span className="google-mark"><GoogleMark /></span>}
                <span>{pending ? 'Connecting to Google…' : user ? 'Open your studio' : 'Start creating with Google'}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <a className="button lp-cta-secondary" href="#samples">
                <Play size={14} aria-hidden="true" /> Watch samples
              </a>
            </div>
            <div className="lp-stat-strip" aria-label="Sparkle highlights">
              <div><strong>480p–4K</strong><span>Output quality</span></div>
              <div><strong>20 cr / ₹1</strong><span>Simple credits</span></div>
              <div><strong>No expiry</strong><span>One-time packs</span></div>
            </div>
            {error && <p className="form-error landing-error" role="alert">{error}</p>}
          </div>

          <SparkleFilmPlayer onExpand={setActiveVideo} />
        </section>

        <section className="lp-section page-width" id="happywan" aria-labelledby="happywan-heading">
          <div className="lp-happywan-card">
            <div className="lp-happywan-copy">
              <span className="lp-pill-badge is-amber">
                <Zap size={13} aria-hidden="true" /> Featured Model · HappyWan
              </span>
              <h2 id="happywan-heading">
                Meet <span>HappyWan</span> — cinematic motion without the heavy price tag.
              </h2>
              <p>
                Built for creators who want expressive movement, crisp framing, and fast turnarounds. Generate standalone clips or chain shots right inside Sparkle with crystal-clear per-second credit pricing.
              </p>
              <div className="lp-happywan-highlights">
                {HAPPYWAN_HIGHLIGHTS.map(([Icon, title, copy]) => (
                  <div className="lp-hw-item" key={title}>
                    <span className="lp-hw-icon"><Icon size={16} aria-hidden="true" /></span>
                    <div>
                      <strong>{title}</strong>
                      <span>{copy}</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="lp-happywan-actions">
                <button className="button lp-cta-primary" type="button" onClick={enterWorkspace} disabled={!ready || pending}>
                  <span>Try HappyWan in Studio</span>
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
                <span className="lp-hw-prime-note">Also available: <strong>HappyWan Prime</strong> from 141 cr/s</span>
              </div>
            </div>

            <div className="lp-happywan-rates" aria-label="HappyWan credit pricing per second">
              <div className="lp-rates-head">
                <strong>HappyWan Rates</strong>
                <span>Per second · rounded up</span>
              </div>
              <div className="lp-tier-list">
                {HAPPYWAN_TIERS.map((tier) => (
                  <div className={`lp-tier-row${tier.featured ? ' is-featured' : ''}`} key={tier.res}>
                    <div>
                      <span className="lp-tier-res">{tier.res}{tier.featured && <em>Popular</em>}</span>
                      <small>{tier.note}</small>
                    </div>
                    <strong className="lp-tier-price">{tier.creditsPerSec}<span>cr/s</span></strong>
                  </div>
                ))}
              </div>
              <p className="lp-rates-foot">
                Example: a 5s clip at 480p uses <strong>377 credits</strong>. See exact quotes live before every generation.
              </p>
            </div>
          </div>
        </section>

        <section className="lp-section page-width" id="samples" aria-labelledby="samples-heading">
          <div className="lp-section-head">
            <span className="lp-pill-badge is-violet">
              <Film size={13} aria-hidden="true" /> Showcase
            </span>
            <h2 id="samples-heading">Real videos generated inside Sparkle.</h2>
            <p>Click any clip to watch in fullscreen with full audio and playback controls.</p>
          </div>
          <div className="lp-sample-grid">
            {SAMPLE_VIDEOS.map((sample) => (
              <SampleCard key={sample.id} sample={sample} onSelect={setActiveVideo} />
            ))}
          </div>
        </section>

        <section className="lp-section page-width" id="workspace" aria-labelledby="workspace-heading">
          <div className="lp-section-head is-left">
            <span className="lp-pill-badge is-cyan">
              <Clapperboard size={13} aria-hidden="true" /> Built for creators
            </span>
            <h2 id="workspace-heading">Everything you need from spark to final cut.</h2>
          </div>
          <div className="lp-features-grid">
            {PLATFORM_FEATURES.map(([Icon, title, description, tone]) => (
              <article className={`lp-feature-card tone-${tone}`} key={title}>
                <span className="lp-feature-icon"><Icon size={20} strokeWidth={1.8} aria-hidden="true" /></span>
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="lp-cta-banner-wrap page-width">
          <div className="lp-cta-banner">
            <div>
              <h2>Ready to direct your next scene?</h2>
              <p>Sign in with Google, pick a starter credit pack from ₹99, and generate your first video in under a minute.</p>
            </div>
            <button className="button lp-cta-primary" type="button" onClick={enterWorkspace} disabled={!ready || pending}>
              {!user && <span className="google-mark"><GoogleMark /></span>}
              <span>{pending ? 'Connecting…' : 'Make a scene'}</span>
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </section>
      </main>

      <footer className="landing-footer lp-footer page-width">
        <Brand />
        <span>For independent creators, producers, and writers.</span>
      </footer>

      <VideoLightbox media={activeVideo} onClose={() => setActiveVideo(null)} />
    </div>
  )
}
