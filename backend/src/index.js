import { createScriptAssistant } from './script-assistant.js'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { createApp } from './app.js'
import { createArgoLinkAssetExtractor } from './asset-extraction.js'
import { createArgoLinkImageGenerator, createArgoLinkPromptGenerator, createCloudinaryAssetUploader } from './asset-generation.js'
import { createCloudinaryVideoUploader } from './cloudinary-video.js'
import { createArgoLinkProductionAgent, createCreativePlanner } from './production-agent.js'
import { createDerivativeAnalyzer } from './derivative-analysis.js'
import { openPostgresStore } from './postgres/store.js'
import { createStoryboardAuditor, createStoryboardPlanner } from './storyboard-planner.js'
import { createArgoLinkVideoProvider, createIndependentPromptRefiner, createVideoPromptPlanner } from './video-generation.js'
import { createBillingSystem } from './billing/index.js'

const projectId = process.env.FIREBASE_PROJECT_ID?.trim()
if (!projectId) {
  throw new Error('Set FIREBASE_PROJECT_ID in backend/.env to enable authentication.')
}
// ID token verification uses the project ID and Google's public signing keys.
const auth = getAuth(initializeApp({ projectId }))
const store = await openPostgresStore()
const billing = createBillingSystem({
  pool: store.pool,
  env: process.env,
  argoLinkApiKey: process.env.ARGOLINK_API_KEY,
})
const textTransport = {
  apiKey: process.env.ARGOLINK_API_KEY,
  apiFormat: process.env.ARGOLINK_API_FORMAT?.trim() || undefined,
  baseUrl: process.env.ARGOLINK_BASE_URL?.trim() || undefined,
}
const textConfig = { ...textTransport, model: process.env.ARGOLINK_MODEL?.trim() || undefined }
const videoPromptConfig = {
  ...textTransport,
  videoModel: process.env.ARGOLINK_VIDEO_PROMPT_MODEL?.trim() || textConfig.model,
}

const app = createApp({
  store,
  verifyIdToken: (token) => auth.verifyIdToken(token),
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
  extractAssets: createArgoLinkAssetExtractor(textConfig),
  generateAssetPrompt: createArgoLinkPromptGenerator(textConfig),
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
  uploadVideo: createCloudinaryVideoUploader({
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    cloudApiKey: process.env.CLOUDINARY_API_KEY,
    cloudApiSecret: process.env.CLOUDINARY_API_SECRET,
  }),
  productionAgent: createArgoLinkProductionAgent(textConfig),
  creativePlanner: createCreativePlanner(textConfig),
  derivativeAnalyzer: createDerivativeAnalyzer(textConfig),
  storyboardPlanner: createStoryboardPlanner(textConfig),
  storyboardAuditor: createStoryboardAuditor(textConfig),
  videoPromptPlanner: createVideoPromptPlanner(videoPromptConfig),
  independentPromptRefiner: createIndependentPromptRefiner({
    ...videoPromptConfig,
    model: textConfig.model,
  }),
  scriptAssistant: createScriptAssistant(textConfig),
  videoProvider: createArgoLinkVideoProvider({ apiKey: process.env.ARGOLINK_API_KEY }),
  billing,
})
billing.startBackgroundJobs()
console.log(`[billing] Razorpay mode: ${billing.config.razorpay.mode} (webhooks: ${billing.config.razorpay.webhookConfigured ? 'enabled' : 'disabled'})`)
const port = Number(process.env.PORT || 3001)
const host = process.env.HOST || 'localhost'
const server = app.listen(port, host, () => console.log(`Sparkle API at http://${host}:${port}`))
server.once('close', () => {
  app.locals.videoWorker?.stop()
  billing.stopBackgroundJobs()
  void store.close().catch((error) => console.error('Could not close PostgreSQL connections:', error))
})
