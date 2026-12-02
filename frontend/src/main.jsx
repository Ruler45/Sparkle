import '@fontsource-variable/dm-sans'
import '@fontsource-variable/manrope'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Toaster } from 'sonner'
import { AuthProvider } from './auth'
import { AssetExtractionMonitor } from './AssetExtractionMonitor'
import Landing from './Landing'
import { ProjectDetails, ProjectOverview, Projects, Team, Workspace } from './Workspace'
import { ProjectSection, projectPages } from './ProjectSections'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <AssetExtractionMonitor />
        <Toaster position="top-right" theme="dark" closeButton />
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/app" element={<Workspace />}>
            <Route index element={<Projects />} />
            <Route path="projects/:projectId" element={<ProjectDetails />}>
              <Route index element={<ProjectOverview />} />
              {projectPages.map(({ Component = ProjectSection, ...page }) => (
                <Route key={page.path} path={page.path} element={<Component key={page.path} page={page} />} />
              ))}
            </Route>
            <Route path="team" element={<Team />} />
            <Route path="*" element={<Navigate to="/app" replace />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
