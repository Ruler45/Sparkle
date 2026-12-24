import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workspaceBoundaryKey } from './workspaceRouteKey.mjs'
const route = '/app/project/video-production'
test('all planning and automation stages share one production shell', () => {
  const routeKey = workspaceBoundaryKey(route, '?projectId=one&episodeId=ep')
  for (const stage of ['assets', 'director', 'storyboard-table', 'storyboard', 'video-workspace', 'automation']) {
    assert.equal(workspaceBoundaryKey(route, '?stage=' + stage + '&episodeId=ep&projectId=one'), routeKey)
  }
  assert.equal(workspaceBoundaryKey(route + '/', '?projectId=one&episodeId=other'), routeKey)
})
test('new project or route resets the shell', () => {
  assert.notEqual(workspaceBoundaryKey(route, '?projectId=one'), workspaceBoundaryKey(route, '?projectId=two'))
  assert.notEqual(workspaceBoundaryKey(route, '?projectId=one'), workspaceBoundaryKey('/app/project/script-management', '?projectId=one'))
})
