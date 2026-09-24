require('dotenv').config({ path: require('path').join(__dirname, '.env.dev') });
const mariadb = require('mariadb');

function authenticateToken(req, res, next) {
  const rolesHeader = req.headers['x-mock-roles'];
  req.user = {
    id: 1,
    username: 'devuser',
    roles: rolesHeader ? rolesHeader.split(',').map(r => r.trim()) : ['developer']
  };
  next();
}
const authenticateTokenFromHeaderOrQuery = authenticateToken;

function checkRole(allowedRoles) {
  return (req, res, next) => {
    const roles = (req.user && req.user.roles) || [];
    const ok = roles.includes('developer') || roles.some(r => allowedRoles.includes(r));
    if (!ok) return res.status(403).json({ error: 'Insufficient permissions' });
    next();
  };
}

const pool = mariadb.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'example_dev',
  connectionLimit: 5,
  bigIntAsNumber: true,
  insertIdAsNumber: true
});

const FIXTURE_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff', 'user'];
const FIXTURE_USERS = [
  { id: 1, username: 'devuser', email: 'devuser@example.test', first_name: 'Dev', last_name: 'User', status: 'active', roles: ['developer'] },
  { id: 2, username: 'admin1', email: 'admin1@example.test', first_name: 'Admin', last_name: 'One', status: 'active', roles: ['administrator'] },
  { id: 3, username: 'staff1', email: 'staff1@example.test', first_name: 'Staff', last_name: 'One', status: 'active', roles: ['facility_staff'] }
];
async function listRoles() { return FIXTURE_ROLES; }
async function listUsers() { return FIXTURE_USERS; }

async function callModule(token, moduleId, method, path, opts) {
  return { ok: false, status: 404, data: null, error: `Module '${moduleId}' not installed` };
}

async function getUserWorkspacePath(user) {
  return { active: true, path: `/mock/workspace/${user.id}`, reason: null };
}

module.exports = {
  authenticateToken,
  authenticateTokenFromHeaderOrQuery,
  checkRole,
  listRoles,
  listUsers,
  getUserWorkspacePath,
  callModule,
  pool,
  apiBasePath: '/api',
  config: {
    apiBasePath: '/api',
    appName: 'Module Dev Harness',
    bannerTitle: 'Module Dev Harness',
    superuserRole: 'developer',
    nodeEnv: 'development'
  }
};
