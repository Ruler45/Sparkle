export const workspaceRoles = new Set(['admin', 'producer', 'writer'])

export function canEditProject(project, user) {
  return project.ownerId === user.id || user.role === 'admin' || user.role === 'producer'
}
