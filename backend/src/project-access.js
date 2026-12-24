export const workspaceRoles = new Set(['admin', 'producer', 'writer'])
export const researchRoles = new Set(['admin', 'researcher'])
export const canAccessResearch = user => Boolean(user && researchRoles.has(user.role))
export const STARTER_PLAN_MAX_PAISE = 9900

export function canEditProject(project, user) {
  if (project.ownerId === user.id) return true
  if (project.memberRole != null) return project.memberRole === 'editor'
  // Older shares inherit the collaborator's workspace permissions.
  return user.role === 'admin' || user.role === 'producer'
}

export function isIndependentOnlyUser(user, highestPlan = null) {
  if (!user) return true
  if (workspaceRoles.has(user.role)) return false
  if (highestPlan && Number(highestPlan.pricePaise) > STARTER_PLAN_MAX_PAISE) return false
  return true
}

export function canAccessProjectType(projectType, user, highestPlan = null) {
  if (!isIndependentOnlyUser(user, highestPlan)) return true
  return projectType === 'independent'
}
