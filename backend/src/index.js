import { createScriptAssistant } from './script-assistant.js'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { createApp } from './app.js'
import { createArgoLinkAssetExtractor } from './asset-extraction.js'
import { createArgoLinkImageGenerator, createArgoLinkPromptGenerator, createCloudinaryAssetUploader } from './asset-generation.js'
import { createArgoLinkProductionAgent, createCreativePlanner } from './production-agent.js'
import { createDerivativeAnalyzer } from './derivative-analysis.js'
import { openPostgresStore } from './postgres/store.js'
import { createStoryboardAuditor, createStoryboardPlanner } from './storyboard-planner.js'
import { createArgoLinkVideoProvider, createIndependentPromptRefiner, createVideoPromptPlanner } from './video-generation.js'

const projectId = process.env.FIREBASE_PROJECT_ID?.trim()
if (!projectId) {
  throw new Error('Set FIREBASE_PROJECT_ID in backend/.env to enable authentication.')
}
// ID token verification uses the project ID and Google's public signing keys.
const auth = getAuth(initializeApp({ projectId }))
const store = await openPostgresStore()
const app = createApp({
  store,
  verifyIdToken: (token) => auth.verifyIdToken(token),
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
  extractAssets: createArgoLinkAssetExtractor({
    apiKey: process.env.ARGOLINK_API_KEY,
    model: process.env.ARGOLINK_MODEL?.trim() || undefined,
  }),
  generateAssetPrompt: createArgoLinkPromptGenerator({
    apiKey: process.env.ARGOLINK_API_KEY,
    model: process.env.ARGOLINK_MODEL?.trim() || undefined,
  }),
  generateAssetImage: createArgoLinkImageGenerator({
    apiKey: process.env.ARGOLINK_API_KEY,
    model: process.env.ARGOLINK_IMAGE_MODEL?.trim() || undefined,
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    cloudApiKey: process.env.CLOUDINARY_API_KEY,
    cloudApiSecret: process.env.CLOUDINARY_API_SECRET,
  }),
  uploadAssetImage: createCloudinaryAssetUploader({
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    cloudApiKey: process.env.CLOUDINARY_API_KEY,
    cloudApiSecret: process.env.CLOUDINARY_API_SECRET,
  }),
  productionAgent: createArgoLinkProductionAgent({
    apiKey: process.env.ARGOLINK_API_KEY,
    model: process.env.ARGOLINK_MODEL?.trim() || undefined,
  }),
  creativePlanner: createCreativePlanner({ apiKey: process.env.ARGOLINK_API_KEY, model: process.env.ARGOLINK_MODEL?.trim() || undefined }),
  derivativeAnalyzer: createDerivativeAnalyzer({ apiKey: process.env.ARGOLINK_API_KEY, model: process.env.ARGOLINK_MODEL?.trim() || undefined }),
  storyboardPlanner: createStoryboardPlanner({ apiKey: process.env.ARGOLINK_API_KEY, model: process.env.ARGOLINK_MODEL?.trim() || undefined }),
  storyboardAuditor: createStoryboardAuditor({ apiKey: process.env.ARGOLINK_API_KEY, model: process.env.ARGOLINK_MODEL?.trim() || undefined }),
  videoPromptPlanner: createVideoPromptPlanner({
    apiKey: process.env.ARGOLINK_API_KEY,
    model: process.env.ARGOLINK_VIDEO_PROMPT_MODEL?.trim() || process.env.ARGOLINK_MODEL?.trim() || undefined,
  }),
  independentPromptRefiner: createIndependentPromptRefiner({
    apiKey: process.env.ARGOLINK_API_KEY,
    model: process.env.ARGOLINK_VIDEO_PROMPT_MODEL?.trim() || process.env.ARGOLINK_MODEL?.trim() || undefined,
  }),
  scriptAssistant: createScriptAssistant({ apiKey: process.env.ARGOLINK_API_KEY, model: process.env.ARGOLINK_MODEL?.trim() || undefined }),
  videoProvider: createArgoLinkVideoProvider({ apiKey: process.env.ARGOLINK_API_KEY }),
})
const port = Number(process.env.PORT || 3001)
const host = process.env.HOST || 'localhost'
const server = app.listen(port, host, () => console.log(`Sparkle API at http://${host}:${port}`))
server.once('close', () => {
  app.locals.videoWorker?.stop()
  void store.close().catch((error) => console.error('Could not close PostgreSQL connections:', error))
})
