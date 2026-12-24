// UI navigation is not a new workspace. Only project/account and route identity
// should reset the production shell; query parameters are episode/stage state.
export function workspaceBoundaryKey(pathname, search) {
  const path = pathname.replace(/\/+$/, '')
  if (path === '/app/project/video-production') {
    return path + ':' + (new URLSearchParams(search).get('projectId') ?? '')
  }
  return pathname + search
}
