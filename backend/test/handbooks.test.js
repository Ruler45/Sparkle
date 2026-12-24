import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeHandbooks, resolveVisualHandbook, resolveDirectorsHandbook } from '../src/handbooks.js'
import { buildAssetImagePrompt } from '../src/asset-visual-manual.js'

test('curated visual and director handbook presets have stable unique IDs and actionable instructions', () => {
  const catalog = mergeHandbooks()
  for (const items of [catalog.visualHandbooks, catalog.directorsHandbooks]) {
    assert.equal(new Set(items.map(item => item.id)).size, items.length)
    assert.equal(items.at(-1).id, 'custom')
    assert.ok(items.filter(item => /anime|shonen/.test(item.id) && item.instructions.length > 500).length >= 4)
  }
  const object = resolveVisualHandbook({ visualHandbookId: 'anime-luminous-cinema' }, catalog.visualHandbooks)
  assert.equal(object.id, 'anime-luminous-cinema')
  assert.match(buildAssetImagePrompt({ type: 'character', prompt: 'A person wearing a red coat' }, object), /Luminous Cinematic Anime/)
  const director = resolveDirectorsHandbook({ directorsHandbookId: 'shonen-micro-cliffhanger' }, catalog.directorsHandbooks)
  assert.match(director.instructions, /exact events/)
})

test('workspace edits override built-ins, while project overrides win and per-project sentinel stays last', () => {
  const edited = mergeHandbooks([{ id: 'anime-micro-episode', kind: 'visual', name: 'Edited anime', summary: 'Edited', instructions: 'A bespoke look.' }])
  const item = edited.visualHandbooks.find(item => item.id === 'anime-micro-episode')
  assert.equal(item.origin, 'overridden')
  assert.equal(resolveVisualHandbook({ visualHandbookId: item.id }, edited.visualHandbooks).instructions, 'A bespoke look.')
  assert.equal(resolveVisualHandbook({ visualHandbookId: item.id, visualHandbook: '  User override.  ' }, edited.visualHandbooks).instructions, 'User override.')
  assert.equal(edited.visualHandbooks.at(-1).origin, 'project')
})