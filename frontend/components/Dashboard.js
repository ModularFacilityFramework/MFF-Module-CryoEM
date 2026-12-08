// This module's top-level content - the component actually passed to
// registerDashboardTab in frontend/index.js, the same page from the Dashboard's
// tab row and from the left menu. Core applies the outer page padding and
// background, so this component starts directly with its own sub-tab bar, no
// full-page wrapper of its own. See
// docs/MFF-Core_module-ui-guide.md (sub-tab bar pattern) for where these style values
// come from - they're not invented, they match core's own Setup tab
// (Preferences/File Upload) exactly, so this stays visually native.
//
// Core's project tabs (coreApi.ui.ProjectTabs) sit at the top. The tabs marked
// byProject show the records of the selected project and get its `selection`.
//
// Add a new tab here for every real page/section this module grows, with a page
// in module.manifest.json: core's Access page decides who sees each one, and the
// backend enforces it. A saved tab that is gone (or not the user's) opens the
// first one.
import React, { useRef } from 'react';
import SampleTab from './SampleTab';
import FormsTab from './FormsTab';
import ExperimentsTab from './ExperimentsTab';
import TemControlTab from './TemControlTab';
import CryosparcTab from './CryosparcTab';
import RawdataTab from './RawdataTab';
import EpuTab from './EpuTab';
import { usePageState } from '../usePageState';
import { NO_PROJECT_TABS, pageScope } from '../projects';
import { Help } from '../help';

const SAMPLE_TAB = { key: 'sample', label: 'Sample', component: SampleTab, byProject: true };

// The forms hold people's reports. It comes after Sample.
const FORMS_TAB = { key: 'forms', label: 'Forms', component: FormsTab, byProject: true };

// Experiments span projects, so the project tabs do not filter them. It comes
// after Forms.
const EXPERIMENTS_TAB = { key: 'experiments', label: 'Experiments', component: ExperimentsTab };

// TemControl can drive a microscope.
const TEMCONTROL_TAB = { key: 'temcontrol', label: 'TemControl', component: TemControlTab };
// cryoSPARC can delete projects. Either permission shows the tab;
// "cryosparc_manage" also allows changing things.
const CRYOSPARC_TAB = { key: 'cryosparc', label: 'cryoSPARC', component: CryosparcTab };
// Raw data lists the facility's discs.
const RAWDATA_TAB = { key: 'rawdata', label: 'Raw data', component: RawdataTab };
// EPU import comes before Raw data: where an EPU session arrives and is copied from
const EPU_TAB = { key: 'epu', label: 'EPU import', component: EpuTab };
const isRawOpen = v => v === null || (typeof v === 'object' && Number.isInteger(v.datasetId) &&
  (v.dirId === null || Number.isInteger(v.dirId)));

const tabBarStyle = {
  display: 'flex',
  borderBottom: '1px solid var(--line)',
  marginBottom: 0,
  backgroundColor: 'var(--surface-alt)'
};

function tabStyle(isActive) {
  return {
    padding: '5px 14px',
    cursor: 'pointer',
    backgroundColor: isActive ? 'var(--surface)' : 'transparent',
    borderBottom: isActive ? '2px solid var(--brand)' : 'none',
    color: isActive ? 'var(--brand)' : 'var(--ink)',
    fontWeight: isActive ? 600 : 'normal',
    border: isActive ? '1px solid var(--line)' : 'none',
    fontSize: '13px'
  };
}

const contentPanelStyle = {
  backgroundColor: 'var(--surface)',
  padding: '8px',
  border: '1px solid var(--line)',
  borderRadius: '0 0 4px 4px'
};

const helpStyle = { marginLeft: 'auto', alignSelf: 'center', paddingRight: '6px' };
const loadingStyle = { textAlign: 'center', padding: '20px' };
const oldCoreStyle = { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', border: '1px solid var(--status-warn)', borderRadius: '4px', padding: '8px 12px', marginBottom: '12px' };

function Dashboard({ coreApi }) {
  const [savedTab, setActiveTab] = usePageState(
    coreApi, 'dashboard.activeTab', null, v => v === null || typeof v === 'string'
  );
  // the Forms tab was called Proposal
  const activeTab = savedTab === 'proposal' ? FORMS_TAB.key : savedTab;

  // what Raw data had open: "Open in Raw data" on the EPU tab sets it, then shows that tab
  const [, setRawOpen] = usePageState(coreApi, 'rawdata.open', null, isRawOpen);
  const [, setRawView] = usePageState(coreApi, 'rawdata.view', 'datasets', ['datasets', 'search']);

  // The last loaded project selection: kept while core reloads the tabs, so the
  // page below is not thrown away (a failed load shows nothing of a project).
  const lastSelection = useRef(null);

  // which core is running does not change, so neither does the hook order
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const moduleAccess = coreApi.useModuleAccess ? coreApi.useModuleAccess('cryoem') : null;
  const pages = moduleAccess && !moduleAccess.loading && Array.isArray(moduleAccess.pages) ? moduleAccess.pages : [];
  // Where the temcontrol module is installed, it shows TemControl as its own
  // sub-tab of this page, and this module's own tab is left out.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const temcontrolModule = coreApi.useModuleAccess ? coreApi.useModuleAccess('temcontrol') : null;
  const partUnknown = !!temcontrolModule && temcontrolModule.loading;
  const ownTemControl = !(temcontrolModule && (temcontrolModule.loading || temcontrolModule.visible));
  // Read shows a page, write changes it (core v0.1.328; an older core has no
  // levels). `has` decides which tabs there are, `writes` what can be pressed.
  const has = key => pages.includes(key);
  const writes = key => has(key) && (!moduleAccess.canWrite || moduleAccess.canWrite(key));
  const canTemControl = ownTemControl && has(TEMCONTROL_TAB.key);
  const canManageCryosparc = writes('cryosparc_manage');
  const canCryosparc = has('cryosparc_manage') || has(CRYOSPARC_TAB.key);
  const canRunEpu = writes('epu_run');
  const canEpu = has('epu_run') || has(EPU_TAB.key);
  const canManageRawdata = writes('rawdata_manage');
  const canRawdata = has('rawdata_manage') || has(RAWDATA_TAB.key);
  const canExport = writes('cryosparc_export');
  const canSample = has(SAMPLE_TAB.key);
  const canForms = has(FORMS_TAB.key);
  const canManageExperiments = writes('experiments_manage');
  const canExperiments = has('experiments_manage') || has(EXPERIMENTS_TAB.key);

  // wait for core's answer instead of falling back to another tab, or to none
  const awaitingPages = (!!moduleAccess && moduleAccess.loading) ||
    (activeTab === TEMCONTROL_TAB.key && partUnknown);
  if (awaitingPages) return <div style={loadingStyle}>Loading...</div>;

  const visibleTabs = [
    [canSample, SAMPLE_TAB],
    [canForms, FORMS_TAB],
    [canExperiments, EXPERIMENTS_TAB],
    [canTemControl, TEMCONTROL_TAB],
    [canEpu, EPU_TAB],
    [canRawdata, RAWDATA_TAB],
    [canCryosparc, CRYOSPARC_TAB]
  ].filter(([may]) => may).map(([, tab]) => tab);

  const currentTab = visibleTabs.find(t => t.key === activeTab) || visibleTabs[0];
  if (!currentTab) return <div style={loadingStyle}>You don't have access to any tab in this module.</div>;
  const ActiveComponent = currentTab.component;

  function page(selection) {
    if (selection.ready) lastSelection.current = selection;
    let shown = selection.ready ? selection : (selection.error ? null : lastSelection.current);
    // nothing new can be made on a page that may only be read
    if (shown && currentTab.byProject && !writes(currentTab.key)) {
      shown = { ...shown, canWrite: false, canCreate: false, reason: 'You can only read this page.' };
    }
    return (
      <div>
        <div style={tabBarStyle}>
          {visibleTabs.map(tab => (
            <div
              key={tab.key}
              style={tabStyle(tab.key === currentTab.key)}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </div>
          ))}
          <span style={helpStyle}><Help coreApi={coreApi} page={currentTab.key} label={currentTab.label} /></span>
        </div>
        <div style={contentPanelStyle}>
          {currentTab.key === CRYOSPARC_TAB.key && <CryosparcTab coreApi={coreApi} canManage={canManageCryosparc} />}
          {currentTab.key === RAWDATA_TAB.key &&
            <RawdataTab coreApi={coreApi} canManage={canManageRawdata} canExport={canExport} />}
          {currentTab.key === EPU_TAB.key && (
            <EpuTab coreApi={coreApi} canRun={canRunEpu} onOpenDataset={canRawdata ? id => {
              setRawOpen({ datasetId: id, dirId: null });
              setRawView('datasets');
              setActiveTab(RAWDATA_TAB.key);
            } : null} />
          )}
          {currentTab.key === EXPERIMENTS_TAB.key && <ExperimentsTab coreApi={coreApi} canManage={canManageExperiments} />}
          {currentTab.key === TEMCONTROL_TAB.key && <TemControlTab coreApi={coreApi} canWrite={writes(TEMCONTROL_TAB.key)} />}
          {currentTab.byProject && shown && (
            // keyed by project: each project tab has its own open record and draft
            <ActiveComponent key={`${currentTab.key}:${pageScope(shown)}`} coreApi={coreApi} selection={shown} />
          )}
        </div>
      </div>
    );
  }

  const ProjectTabs = coreApi.ui && coreApi.ui.ProjectTabs;
  if (!ProjectTabs) {
    return (
      <div>
        <div style={oldCoreStyle}>Project tabs need MFF-core v0.1.227 or later.</div>
        {page(NO_PROJECT_TABS)}
      </div>
    );
  }
  return <ProjectTabs rememberAs="cryoem.dashboard" moduleId="cryoem">{page}</ProjectTabs>;
}

export default Dashboard;
