// Module entry point. mff-core's auto-loader (App_frontend/src/core/moduleLoader.js)
// finds this file and calls register(coreApi) once at app startup - see
// docs/MFF-Core_module-core-api.md for the full coreApi contract. This file is the ONLY place
// this module's frontend talks to core.
//
// registerDashboardTab with sidebarEntry: true is the default wiring - one
// call gives both a sidebar button and a Dashboard tab, landing on
// Dashboard with this tab already selected when the sidebar button is
// clicked. registerMenuPage (a fully separate page, never inside
// Dashboard) is only for content that genuinely can't live inside
// Dashboard's shared tab bar - not this module's case, so it isn't used
// here. See docs/MFF-Core_module-ui-guide.md.
//
// `position` sets this tab's default place in the bar (lower = further
// left; core's own tabs use 5/10/15, so this lands in the gap right after
// 10). An admin running this deployment can override it without touching
// this code: MODULE_CRYOEM_DASHBOARD_POSITION=<number> in
// App_backend/.env wins over whatever's hardcoded here.
import Dashboard from './components/Dashboard';
import { usesViewerPage } from './viewerPage';
import TemControlTab from './components/TemControlTab';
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
  // TemControl shows like a viewer (Moorhen): its own page, full height, no padding,
  // Focus mode on (user's rule, 03/12/2026). Dashboard leaves its tab out when this
  // happens (same test); an older core keeps it as a Dashboard tab.
  if (usesViewerPage(coreApi)) {
    coreApi.registerMenuPage(manifest.id, {
      key: 'temcontrol',
      label: 'TemControl',
      path: '/cryoem-temcontrol',
      component: () => <TemControlTab coreApi={coreApi} />,
      pageKey: 'temcontrol',
      icon: 'Tc',
      focus: true,
      viewer: true
    });
  }
}
