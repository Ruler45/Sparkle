import { openPostgresStore } from './postgres/store.js'

const email = process.argv[2]?.trim().toLowerCase()
if (!email) {
  console.error('Usage: pnpm run grant-admin your-google-email@example.com')
  process.exit(1)
}

const store = await openPostgresStore()
try {
  const accounts = await store.findUsers(email)
  if (accounts.length !== 1) {
    console.error(accounts.length
      ? 'Multiple accounts use this email.'
      : 'This Google account must sign in once before it can be granted admin access.')
    process.exitCode = 1
  } else {
    await store.setRole(accounts[0].id, 'admin')
    console.log('Admin access granted.')
  }
} finally {
  await store.close()
}
