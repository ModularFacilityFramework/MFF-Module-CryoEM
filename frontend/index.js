// Module entry point. mff-core's auto-loader (App_frontend/src/core/moduleLoader.js)
// finds this file and calls register(coreApi) once at app startup - see
// docs/MFF-Core_module-core-api.md for the full coreApi contract. This file is the ONLY place
// this module's frontend talks to core.
//
// The module is ONE page: registerDashboardTab with sidebarEntry: true gives
// both a left-menu entry and a Dashboard tab, and both show the same page, with
// the sub-tabs of the modules installed into this one (user's rule). No
// registerMenuPage here: it would be a second page without them.
//
// `position` sets this tab's default place in the bar (lower = further
// left; core's own tabs use 5/10/15, so this lands in the gap right after
// 10). An admin running this deployment can override it without touching
// this code: MODULE_CRYOEM_DASHBOARD_POSITION=<number> in
// App_backend/.env wins over whatever's hardcoded here.
import Dashboard from './components/Dashboard';
import manifest from '../module.manifest.json';
import { setSharedDates } from './dates';

export function register(coreApi) {
  setSharedDates(coreApi.dates);
  coreApi.registerDashboardTab(manifest.id, {
    key: manifest.id,
    label: manifest.label,
    component: () => <Dashboard coreApi={coreApi} />,
    sidebarEntry: true,
    position: 11,
    icon: 'Cr',
    // the page can go into Focus mode (older cores ignore these fields)
    focus: true,
    // modules installed into cryoem (cremp, temcontrol; core 0.1.283) show
    // their pages as sub-tabs of this page
    hostsParts: true
  });
}
