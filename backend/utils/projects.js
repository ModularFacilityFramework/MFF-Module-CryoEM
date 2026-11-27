// Projects (owned by the Science module, served by core): who may see and
// change a record that belongs to a project, and registering our records as
// that project's items. See "Projects" in docs/MFF-Core_module-core-api.md and
// docs/MFF-Module-Science_projects.md.
//
// Access comes from coreApi.projects.access (it fails closed). A record saved
// before projects existed is in Science's "Project template" project
// (in_template), or has no project yet. Everyone can read the template, so
// being in it decides nothing: such a record keeps the access rule it had before
// (the caller passes that rule in as `oldRule`).
const { templateProjectId } = require('./projectItems');

const NOT_AVAILABLE = 'Projects are not available here (the module that provides them is not installed).';

async function projectsAvailable(coreApi) {
  return !!coreApi.projects && !!(await coreApi.projects.available());
}

function projectLabel(project) {
  return project ? [project.number, project.title].filter(Boolean).join(' ') : '';
}

// -> { canRead, canWrite, label, reason, isTemplate } for one user and project;
// `reason` says why the user cannot change things in it (null when they can).
async function projectRights(coreApi, user, projectId) {
  if (!await projectsAvailable(coreApi)) return { canRead: false, canWrite: false, label: '', reason: NOT_AVAILABLE };
  const answer = await coreApi.projects.access(user, projectId);
  if (!answer || !answer.can_read) {
    return { canRead: false, canWrite: false, label: '', reason: 'This project does not exist or is not shared with you.' };
  }
  const label = projectLabel(answer.project) || `project ${projectId}`;
  const isTemplate = !!(answer.project && answer.project.is_template);
  if (answer.project && answer.project.archived) return { canRead: true, canWrite: false, label, reason: `Project ${label} is archived.`, isTemplate };
  if (!answer.can_write) return { canRead: true, canWrite: false, label, reason: `You have read-only access to project ${label}.`, isTemplate };
  return { canRead: true, canWrite: true, label, reason: null, isTemplate };
}

// A record from before projects (see the top of this file).
function isOldRecord(row) {
  return !!row.in_template || row.project_id === null || row.project_id === undefined;
}

// Rights on records, asking about each project once per request.
// `oldRule(row)` -> { canRead, canWrite, reason } for a record from before projects.
function recordRights(coreApi, user, oldRule) {
  const byProject = new Map();
  return async function rightsFor(row) {
    if (isOldRecord(row)) return { label: row.in_template ? 'Project template' : '', ...oldRule(row) };
    const key = Number(row.project_id);
    if (!byProject.has(key)) byProject.set(key, projectRights(coreApi, user, key));
    return byProject.get(key);
  };
}

// The row as sent to the page, with what this user may do with it.
function withRights(row, rights) {
  return {
    ...row, in_template: !!row.in_template, project_label: rights.label || '',
    can_write: rights.canWrite, read_only_reason: rights.canWrite ? null : rights.reason
  };
}

// Where a create/update puts a record. `current` is the saved row (null when
// creating), which the caller has already checked the user may change.
// - A record from before projects stays where it is unless a project is picked.
// - Anything else needs a project; picking one needs write access to it, and
//   nothing new goes into the template project.
// -> { projectId, inTemplate } or { status, error }
async function targetProject(coreApi, req, requested, current) {
  const given = requested !== undefined && requested !== null && requested !== '';
  const currentId = current && current.project_id !== null && current.project_id !== undefined ? Number(current.project_id) : null;
  if (current && isOldRecord(current) && (!given || Number(requested) === currentId)) {
    return { projectId: currentId, inTemplate: !!current.in_template };
  }
  const projectId = given ? Number(requested) : currentId;
  if (projectId === null) return { status: 400, error: 'Pick a project.' };
  if (!Number.isInteger(projectId) || projectId <= 0) return { status: 400, error: 'project_id must be a project id' };
  if (projectId === currentId) return { projectId, inTemplate: false };
  if (!await projectsAvailable(coreApi)) return { status: 503, error: NOT_AVAILABLE };
  const rights = await projectRights(coreApi, req.user, projectId);
  if (!rights.canWrite) return { status: 403, error: rights.reason };
  // core v0.1.227 says which project is the template; Science is asked too, for an older core
  if (rights.isTemplate || projectId === await templateProjectId(coreApi, req.headers.authorization)) {
    return { status: 400, error: 'The Project template only holds records made before projects. Pick another project.' };
  }
  return { projectId, inTemplate: false };
}

module.exports = { projectsAvailable, projectRights, recordRights, withRights, targetProject, isOldRecord };
