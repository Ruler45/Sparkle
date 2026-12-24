import { IndependentVideos, ScriptAssistant, ProductionProjectPage } from './ProjectCreationTools'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/manrope'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes, useParams, useLocation } from 'react-router-dom'
import { Toaster } from 'sonner'
import { AuthProvider } from './auth'
import { ResourceProvider } from './Resource'
import { AssetExtractionMonitor } from './AssetExtractionMonitor'
import Landing from './Landing'
import { ProjectDetails, ProjectOverview, Projects, Team, Workspace } from './Workspace'
import { HandbooksAdmin } from './HandbooksAdmin'
import { MicrodramaResearch } from './MicrodramaResearch.jsx'
import { BillingPage } from './BillingPage'
import { BillingAdmin } from './BillingAdmin'
import { ProjectSection, projectPages } from './ProjectSections'

function LegacyProjectRedirect() {
  const { projectId, '*': section } = useParams()
  const location = useLocation()
  const query = new URLSearchParams(location.search)
  query.set('projectId', projectId)
  return <Navigate replace to={`/app/project${section ? `/${section}` : ''}?${query}`} />
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ResourceProvider>
          <AssetExtractionMonitor />
        <Toaster position="top-right" theme="dark" closeButton />
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/app" element={<Workspace />}>
            <Route index element={<Projects key="all" />} />
            <Route path="independent-videos" element={<Projects key="independent" independent />} />
            <Route path="projects/:projectId/*" element={<LegacyProjectRedirect />} />
            <Route path="project" element={<ProjectDetails />}>
              <Route index element={<ProjectOverview />} />
              <Route path="independent-videos" element={<IndependentVideos />} />
              <Route path="script-assistant" element={<ScriptAssistant />} />
              {projectPages.map(({ Component = ProjectSection, ...page }) => (
                <Route key={page.path} path={page.path} element={<ProductionProjectPage><Component key={page.path} page={page} /></ProductionProjectPage>} />
              ))}
            </Route>
            <Route path="research" element={<MicrodramaResearch />} />
            <Route path="billing" element={<BillingPage />} />
            <Route path="admin/billing" element={<BillingAdmin />} />
            <Route path="team" element={<Team />} />
            <Route path="handbooks" element={<HandbooksAdmin />} />
            <Route path="*" element={<Navigate to="/app" replace />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </ResourceProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
