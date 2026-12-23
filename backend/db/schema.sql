-- This module's own tables. No migrations, ever - this file is the single
-- source of truth for this module's schema, edited directly (same rule as
-- mff-core's own App_backend/install/schema.sql). Every table MUST be
-- prefixed with module.manifest.json's tablePrefix ("cryoem_" -
-- rename both together if you rename the module).
--
-- Imported by mff-core's own moduleDatabaseProvisioner.js, against this
-- module's own dedicated database (mff_module_<id>) created for it at
-- Install/Update time - see docs/coreApi.md's database section. For local
-- dev, dev/db/dev-setup.js imports this same file against a throwaway
-- <id>_dev database instead - a separate, non-interacting system.

-- The samples now live in Science (one place for sample information). This table
-- and cryoem_sample_components are NOT used any more by this module.
--
-- Backs SampleTab.js / sampleRoutes.js (gone): one row per sample submitted to the
-- facility. Composition (DNA/RNA/protein present) and the nomenclature
-- (homodimer/heterodimer/etc + stoichiometry code) are deliberately NOT
-- columns here - both are computed live from cryoem_sample_components by
-- backend/utils/nomenclature.js, never stored, so they can't go stale as
-- components are added/edited. nomenclature_override is the one exception:
-- a user-typed replacement for the auto-computed term, for the assemblies
-- it doesn't fit.
CREATE TABLE IF NOT EXISTS cryoem_samples (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  acronym VARCHAR(50) NOT NULL,
  assembly_size_angstrom DECIMAL(10,2) NULL,
  symmetry VARCHAR(20) NULL,
  nomenclature_override VARCHAR(150) NULL,
  buffer_description TEXT NULL,
  ph DECIMAL(4,2) NULL,
  quantity_amount DECIMAL(10,3) NULL,
  quantity_unit VARCHAR(20) NOT NULL DEFAULT 'µL',
  concentration_amount DECIMAL(10,3) NULL,
  concentration_unit VARCHAR(20) NOT NULL DEFAULT 'mg/mL',
  leftover_disposition ENUM('removed_by_user', 'stored_minus80') NULL,
  leftover_notes TEXT NULL,
  scientific_question TEXT NULL,
  tundra_expectation TEXT NULL,
  -- The Science project this sample belongs to. A sample from before projects
  -- has no project_id until Science has taken it into its template project;
  -- then project_id is the template's id and in_template = 1. Either way it
  -- keeps its old access rule. item_* say where it is listed as a project item
  -- (backend/utils/projectItems.js).
  project_id BIGINT NULL,
  in_template TINYINT NULL,
  item_project_id BIGINT NULL,
  item_in_template TINYINT NULL,
  owner_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_owner_id (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per DNA/RNA/protein component of a sample's assembly. `copies` is
-- how many identical copies of this exact component the assembly contains
-- (e.g. 2 for the repeated chain in a homodimer) - this is what
-- nomenclature.js uses to build the stoichiometry code (A2B1, etc.) and the
-- homo-/hetero- term. sort_order preserves the order components were added
-- in, since that order becomes the A/B/C.. lettering.
CREATE TABLE IF NOT EXISTS cryoem_sample_components (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  sample_id BIGINT NOT NULL,
  component_type ENUM('dna', 'rna', 'protein') NOT NULL,
  name VARCHAR(100) NOT NULL,
  function_description TEXT NULL,
  kda DECIMAL(10,2) NULL,
  sequence MEDIUMTEXT NULL,
  copies INT NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  KEY idx_sample_id (sample_id),
  FOREIGN KEY (sample_id) REFERENCES cryoem_samples(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Backs ProposalTab.js / proposalRoutes.js: drafts of Northern cryo-EM BAG
-- time requests (the form in backend/templates/bag-form.docx). One column per
-- question on the form, all free text; `title` is only our own label for
-- finding a draft again - it is not printed on the form. Who sees and changes a
-- proposal follows its project (project_id); one from before projects
-- (in_template, or no project yet) stays its owner's only.
CREATE TABLE IF NOT EXISTS cryoem_proposals (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  nature_of_sample TEXT NULL,
  atlas_screening TEXT NULL,
  preliminary_data TEXT NULL,
  pixel_size TEXT NULL,
  collection_request TEXT NULL,
  number_of_samples TEXT NULL,
  grid_type TEXT NULL,
  protein_acronym VARCHAR(100) NULL,
  protein_function VARCHAR(500) NULL,
  expression_organism VARCHAR(200) NULL,
  particle_size_angstrom DOUBLE NULL,
  particle_mass_kda DOUBLE NULL,
  symmetry VARCHAR(10) NULL,
  particles_per_grid VARCHAR(20) NULL,
  micrographs_requested VARCHAR(20) NULL,
  tomograms_requested VARCHAR(20) NULL,
  grid_foil VARCHAR(20) NULL,
  grid_metal VARCHAR(5) NULL,
  grid_mesh VARCHAR(5) NULL,
  grid_holes VARCHAR(20) NULL,
  applicant_user_id BIGINT NULL,
  applicant_name VARCHAR(200) NULL,
  applicant_job_position_id BIGINT NULL,
  applicant_job_position VARCHAR(100) NULL,
  applicant_group_id BIGINT NULL,
  applicant_group VARCHAR(200) NULL,
  -- As in cryoem_samples: the proposal's project and where it is listed as an item.
  project_id BIGINT NULL,
  in_template TINYINT NULL,
  item_project_id BIGINT NULL,
  item_in_template TINYINT NULL,
  owner_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  -- shown in the Forms list: the BAG or session, and draft (NULL too), ready or submitted
  bag_session VARCHAR(40) NULL,
  status VARCHAR(12) NULL,
  KEY idx_owner_id (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Images attached to a proposal (atlas, micrographs, 2D classes, 3D maps),
-- stored with the proposal and written into the exported .docx.
CREATE TABLE IF NOT EXISTS cryoem_proposal_images (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  proposal_id BIGINT NOT NULL,
  section VARCHAR(20) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(50) NOT NULL,
  width_px INT NOT NULL,
  height_px INT NOT NULL,
  size_bytes INT NOT NULL,
  data LONGBLOB NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_proposal_id (proposal_id),
  FOREIGN KEY (proposal_id) REFERENCES cryoem_proposals(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- "eBIC session report" forms (backend/forms/, formRoutes.js): one row per
-- microscope session. samples is a JSON list, one entry per sample or dataset:
-- its key, name, owner, group, paragraph and the values of the data table's rows
-- (backend/forms/reportRows.json). start_at and end_at are the local day and
-- time as typed (YYYY-MM-DDTHH:mm). version goes up at every save, so that one
-- person's save cannot silently overwrite another's. Project columns as in
-- cryoem_proposals.
CREATE TABLE IF NOT EXISTS cryoem_session_reports (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(200) NOT NULL DEFAULT '',
  bag_session VARCHAR(40) NOT NULL DEFAULT '',
  microscope VARCHAR(40) NOT NULL DEFAULT '',
  start_at VARCHAR(16) NOT NULL DEFAULT '',
  end_at VARCHAR(16) NOT NULL DEFAULT '',
  people VARCHAR(500) NOT NULL DEFAULT '',
  magnification_note VARCHAR(200) NOT NULL DEFAULT '',
  notes TEXT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'draft',
  samples MEDIUMTEXT NULL,
  version INT NOT NULL DEFAULT 1,
  project_id BIGINT NULL,
  in_template TINYINT NULL,
  item_project_id BIGINT NULL,
  item_in_template TINYINT NULL,
  owner_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_owner_id (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Pictures of a session report (2D classes, FSC curves, maps, micrographs),
-- each of one sample (sample_key), in the order they are printed.
CREATE TABLE IF NOT EXISTS cryoem_session_report_images (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  report_id BIGINT NOT NULL,
  sample_key VARCHAR(24) NOT NULL,
  position INT NOT NULL DEFAULT 0,
  kind VARCHAR(12) NOT NULL DEFAULT 'other',
  caption VARCHAR(500) NOT NULL DEFAULT '',
  filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(50) NOT NULL,
  width_px INT NOT NULL,
  height_px INT NOT NULL,
  size_bytes INT NOT NULL,
  data LONGBLOB NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_report_id (report_id),
  FOREIGN KEY (report_id) REFERENCES cryoem_session_reports(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cryoSPARC page (backend/cryosparc/). One row per project folder MFF has seen:
-- the research group the user gave it (core's group id; NULL = not assigned),
-- the cryoSPARC record last seen for it, and the figures of the last count.
-- A folder is known by its real path; path_hash is its SHA-256, because the
-- path is too long to be a unique key. share + inode recognise a folder that
-- was moved within one disc. Times are milliseconds since 1970.
CREATE TABLE IF NOT EXISTS cryoem_cs_folders (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  path_hash CHAR(64) NOT NULL,
  path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  group_id BIGINT NULL,
  -- the disc cryoSPARC's files were last seen on in the folder: its source and
  -- mount point (NULL in rows of modules before 0.1.59). While that disc is not
  -- mounted there, nothing about the folder is judged
  share VARCHAR(500) NULL,
  disc_point VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  inode VARCHAR(32) NULL,
  last_record MEDIUMTEXT NULL,
  deleted_at BIGINT NULL,
  hidden TINYINT(1) NOT NULL DEFAULT 0,
  count_state VARCHAR(12) NOT NULL DEFAULT 'never',
  counted_at BIGINT NULL,
  count_signature VARCHAR(500) NULL,
  figures MEDIUMTEXT NULL,
  links_complete TINYINT(1) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_path_hash (path_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Where the links in a folder lead outside it, one row per destination folder:
-- used to see whether another project's links lead into a folder.
CREATE TABLE IF NOT EXISTS cryoem_cs_links (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  folder_id BIGINT NOT NULL,
  target VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  links BIGINT NOT NULL DEFAULT 1,
  example VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  KEY idx_folder (folder_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Small saved values of the cryoSPARC page (the last listing, so that figures
-- show at once after a restart).
CREATE TABLE IF NOT EXISTS cryoem_cs_state (
  name VARCHAR(40) NOT NULL PRIMARY KEY,
  value LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The cryoSPARC page's action log. A row is written before its request is sent
-- to cryoSPARC, and stays. status: sending, running, unknown (not yet resolved);
-- done, failed, refused, checked. Times are milliseconds since 1970.
CREATE TABLE IF NOT EXISTS cryoem_cs_actions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL,
  record_id VARCHAR(40) NOT NULL,
  project_uid VARCHAR(20) NOT NULL,
  path_hash CHAR(64) NOT NULL,
  path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  title VARCHAR(500) NOT NULL DEFAULT '',
  user_id BIGINT NOT NULL,
  user_name VARCHAR(200) NOT NULL DEFAULT '',
  requested_at BIGINT NOT NULL,
  sent_at BIGINT NULL,
  finished_at BIGINT NULL,
  status VARCHAR(12) NOT NULL,
  detail TEXT NOT NULL,
  before_figures TEXT NULL,
  resolved_by BIGINT NULL,
  resolved_at BIGINT NULL,
  KEY idx_status (status),
  KEY idx_path (path_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- "Add folder" (backend/folders/), for the cryoSPARC and the Raw data tab: the
-- folders added in MFF, each with the disc it was on then. "Remove folder" only
-- sets removed_at; nothing on disc is touched.
-- The scan_* columns are for the Raw data rows (tab = 'rawdata'), for a scanner
-- outside this module (see the table contract in the module's documentation).
-- The module sets them only when a folder is added or added again (scan_state
-- 'never'); after that only the scanner writes them.
-- scan_state: never, running, ok, incomplete, error, unreachable.
-- Scans are asked for through Nucleo, not through this table.
CREATE TABLE IF NOT EXISTS cryoem_added_folders (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  tab VARCHAR(12) NOT NULL,
  path_hash CHAR(64) NOT NULL,
  path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  disc_point VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  disc_source VARCHAR(500) NOT NULL,
  added_by BIGINT NOT NULL,
  added_by_name VARCHAR(200) NOT NULL DEFAULT '',
  added_at BIGINT NOT NULL,
  removed_at BIGINT NULL,
  scan_state VARCHAR(12) NOT NULL DEFAULT 'never',
  scan_started_at BIGINT NULL,
  scan_finished_at BIGINT NULL,
  -- why the last scan was not complete, or failed
  scan_error TEXT NULL,
  UNIQUE KEY uq_tab_path (tab, path_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Raw data tab. The records in cryoem_rd_datasets, cryoem_rd_dirs and
-- cryoem_rd_files are written by a scanner outside this module and only shown by
-- it (the table contract is in the module's documentation).
-- One row per dataset folder. The *_edit columns, edited_by and edited_at are
-- what a person typed over the guess read from the folder's name (NULL = use the
-- guess; '' = deliberately empty). Only the module writes them, never the
-- scanner. They are the only hand-made data in these three tables: the rest can
-- be rebuilt by scanning.
-- loose = 1: the files lying directly in a data or year folder; path_hash then
-- covers that too, so such a row never takes over a dataset's row.
CREATE TABLE IF NOT EXISTS cryoem_rd_datasets (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  folder_id BIGINT NOT NULL,
  path_hash CHAR(64) NOT NULL,
  path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  -- the year folder it is in, relative to the added folder ('' = directly in it)
  container VARCHAR(10) NOT NULL DEFAULT '',
  name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  -- the path in a form that sorts naturally
  path_key VARBINARY(1500) NOT NULL,
  folder_year SMALLINT NULL,
  loose TINYINT(1) NOT NULL DEFAULT 0,
  year_edit SMALLINT NULL,
  place_edit VARCHAR(200) NULL,
  sample_edit VARCHAR(255) NULL,
  date_edit VARCHAR(10) NULL,
  edited_by BIGINT NULL,
  edited_at BIGINT NULL,
  first_seen BIGINT NOT NULL,
  -- set while the folder is not found; its records are kept
  gone_since BIGINT NULL,
  -- the scanner's number for the latest scan; run_open while it is unfinished
  -- (the page then says "Scanning")
  run INT NOT NULL DEFAULT 0,
  run_open TINYINT(1) NOT NULL DEFAULT 0,
  run_mode VARCHAR(8) NULL,
  run_started BIGINT NULL,
  -- never, complete, incomplete
  scan_state VARCHAR(12) NOT NULL DEFAULT 'never',
  scanned_at BIGINT NULL,
  scan_seconds INT NULL,
  scanned_mode VARCHAR(8) NULL,
  rules_version INT NULL,
  files BIGINT NULL,
  links BIGINT NULL,
  bytes BIGINT NULL,
  dirs BIGINT NULL,
  gone_files BIGINT NULL,
  -- JSON: totals by kind, the commonest unrecognised extensions, what went wrong
  kinds TEXT NULL,
  unknown_ext TEXT NULL,
  problems TEXT NULL,
  UNIQUE KEY uq_path (path_hash),
  KEY idx_folder (folder_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- "Rescan" on the Raw data tab (also a removed folder added back): for each
-- dataset of the folder, the scanner's run number (cryoem_rd_datasets.run) when
-- the scan was asked for. The dataset waits for its rescan until its run is
-- higher. Only the module writes this table, never the scanner; of the scanner's
-- own columns the module writes none.
CREATE TABLE IF NOT EXISTS cryoem_rd_rescans (
  dataset_id BIGINT NOT NULL PRIMARY KEY,
  run INT NOT NULL,
  asked_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every directory of a scanned dataset. parent_id 0 = the dataset folder itself.
-- Where a file is, is stored here once and not on every file. Names are kept as
-- bytes, so that no two different names are ever taken for one.
CREATE TABLE IF NOT EXISTS cryoem_rd_dirs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  dataset_id BIGINT NOT NULL,
  parent_id BIGINT NOT NULL DEFAULT 0,
  name VARBINARY(255) NOT NULL,
  -- from the dataset folder
  rel VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  name_key VARBINARY(768) NOT NULL,
  path_key VARBINARY(1500) NOT NULL,
  -- the date it had when last listed in full (nanoseconds); NULL = list it again
  mtime_ns VARCHAR(24) NULL,
  -- its date, for the page (milliseconds)
  mtime BIGINT NULL,
  run INT NOT NULL DEFAULT 0,
  -- new, ok, unreadable
  state VARCHAR(12) NOT NULL DEFAULT 'new',
  gone_since BIGINT NULL,
  -- totals of everything under it that is still there
  files BIGINT NOT NULL DEFAULT 0,
  links BIGINT NOT NULL DEFAULT 0,
  bytes BIGINT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_child (dataset_id, parent_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every file and link, kept narrow: there can be millions. kind is a number from
-- backend/rawdata/kinds.js (a guess from the name alone). size and date are the
-- entry's own: of a link, not of what it points to. A file that disappears stays,
-- with gone_since.
CREATE TABLE IF NOT EXISTS cryoem_rd_files (
  dir_id BIGINT NOT NULL,
  name VARBINARY(255) NOT NULL,
  name_key VARBINARY(768) NOT NULL,
  size BIGINT NOT NULL,
  mtime BIGINT NOT NULL,
  kind TINYINT UNSIGNED NOT NULL,
  gone_since BIGINT NULL,
  PRIMARY KEY (dir_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- "Export to cryoSPARC" (backend/export/). One row per export asked for: what was
-- asked, what exists in cryoSPARC for it so far, and what its jobs were last seen
-- to do. This is the first record of an export; the line "mff-export:<marker>" in
-- cryoSPARC's descriptions is the fallback. Times are milliseconds since 1970.
-- status: creating, stopped, unknown, created, closed, failed (nothing was made
-- in cryoSPARC).
CREATE TABLE IF NOT EXISTS cryoem_cs_exports (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  marker CHAR(16) NOT NULL,
  dataset_id BIGINT NOT NULL,
  dataset_path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  created_by BIGINT NOT NULL,
  created_by_name VARCHAR(200) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  status VARCHAR(12) NOT NULL,
  -- the step it is at, or stopped at
  step VARCHAR(20) NOT NULL DEFAULT '',
  detail TEXT NULL,
  -- JSON
  request MEDIUMTEXT NOT NULL,
  progress MEDIUMTEXT NOT NULL,
  state VARCHAR(12) NOT NULL DEFAULT '',
  state_job VARCHAR(20) NOT NULL DEFAULT '',
  state_at BIGINT NULL,
  -- the last change the person who asked was told of
  notified VARCHAR(40) NOT NULL DEFAULT '',
  UNIQUE KEY uq_marker (marker),
  KEY idx_dataset (dataset_id),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Sharing a new project waits until its export's last job is finished
-- (backend/export/sharing.js): one row for each export that asked for any. Who
-- is to have what is in that export's request.
-- state: pending, sharing (calls are under way), shared, held (a person decides).
-- why, of a held one: failed, gone, refused, unknown, closed.
CREATE TABLE IF NOT EXISTS cryoem_cs_export_shares (
  export_id BIGINT NOT NULL PRIMARY KEY,
  state VARCHAR(8) NOT NULL DEFAULT 'pending',
  why VARCHAR(12) NOT NULL DEFAULT '',
  detail TEXT NULL,
  -- JSON: what became of each person
  results TEXT NULL,
  -- who pressed "Share now"; NULL: MFF shared by itself
  shared_by BIGINT NULL,
  shared_by_name VARCHAR(200) NOT NULL DEFAULT '',
  shared_at BIGINT NULL,
  updated_at BIGINT NOT NULL,
  KEY idx_state (state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The e-mails exports send to whoever clicked Export (backend/export/mail.js),
-- one row each, written before it is sent. mark: 'finished' (waits as pending
-- from the start of the export), or which of the others it is.
-- state: pending, sending, sent, failed.
CREATE TABLE IF NOT EXISTS cryoem_cs_export_mails (
  export_id BIGINT NOT NULL,
  mark VARCHAR(60) NOT NULL,
  to_user BIGINT NOT NULL,
  state VARCHAR(8) NOT NULL DEFAULT 'pending',
  title VARCHAR(200) NOT NULL DEFAULT '',
  message TEXT NULL,
  tries INT NOT NULL DEFAULT 0,
  -- what core's notify() answered
  notified INT NOT NULL DEFAULT 0,
  emailed INT NOT NULL DEFAULT 0,
  error VARCHAR(500) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  -- JSON: who it was sent to, all in To, as [{ name, address, as }]
  recipients TEXT NULL,
  PRIMARY KEY (export_id, mark),
  KEY idx_state (state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- who each of those e-mails is for: everybody sees everybody (To and Cc).
CREATE TABLE IF NOT EXISTS cryoem_cs_export_mail_people (
  export_id BIGINT NOT NULL,
  mark VARCHAR(60) NOT NULL,
  user_id BIGINT NOT NULL,
  is_cc TINYINT NOT NULL DEFAULT 0,
  PRIMARY KEY (export_id, mark, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the e-mail addresses an e-mail also goes to, for people given access who have no
-- MFF account (the address is cryoSPARC's): in To, with the people above.
CREATE TABLE IF NOT EXISTS cryoem_cs_export_mail_extra (
  export_id BIGINT NOT NULL,
  mark VARCHAR(60) NOT NULL,
  email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (export_id, mark, email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The EPU tab (backend/epu/). Its folders, those added with "Add folder", are
-- rows of cryoem_added_folders with tab = 'epu'; a scanner outside this module
-- (CREMP's task epu_scan, asked for through Nucleo) writes their scan_* columns
-- and cryoem_epu_sessions below, and the module only shows them. The app assumes
-- nothing about what a folder holds: the scanner says what it found.
-- cryoem_epu_sessions: one row per session the scanner found in a folder (a
-- folder it did not recognise as one is listed with is_epu = 0). path_hash is
-- the SHA-256, lower-case hex, of the UTF-8 path. Times are milliseconds since
-- 1970. gone_since is set while the folder is not found; its row is kept.
-- scan_state: never, complete, incomplete. marks: JSON of what was recognised.
CREATE TABLE IF NOT EXISTS cryoem_epu_sessions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  folder_id BIGINT NOT NULL,
  path_hash CHAR(64) NOT NULL,
  path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  first_seen BIGINT NOT NULL,
  gone_since BIGINT NULL,
  scan_state VARCHAR(12) NOT NULL DEFAULT 'never',
  scanned_at BIGINT NULL,
  files BIGINT NULL,
  dirs BIGINT NULL,
  bytes BIGINT NULL,
  movies BIGINT NULL,
  newest_at BIGINT NULL,
  is_epu TINYINT NOT NULL DEFAULT 0,
  marks TEXT NULL,
  problems TEXT NULL,
  UNIQUE KEY uq_path (path_hash),
  KEY idx_folder (folder_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cryoem_epu_jobs: the CREMP jobs this module asked Nucleo for (core's job
-- number is the link to Nucleo's own record). kind: import, copy. An import is of
-- the folder source_path; a copy is of the import job `import_id` (so of its
-- source_path), into dest_path. The state of a job is Nucleo's, never kept here.
CREATE TABLE IF NOT EXISTS cryoem_epu_jobs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(8) NOT NULL,
  source_hash CHAR(64) NOT NULL,
  source_path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  dest_hash CHAR(64) NULL,
  dest_path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  import_id BIGINT NULL,
  core_job_id BIGINT NULL,
  -- the parameters sent, as JSON
  params TEXT NULL,
  -- what Nucleo said of the job when it had finished (JSON), so that finished
  -- jobs are not asked about again; NULL while it is unfinished
  settled TEXT NULL,
  requested_by BIGINT NOT NULL,
  requested_by_name VARCHAR(200) NOT NULL DEFAULT '',
  requested_at BIGINT NOT NULL,
  KEY idx_source (source_hash),
  KEY idx_dest (dest_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cryoem_epu_events: import and copy jobs of the old CREMP, read from a file a
-- manager gave the tab, for display only (nothing is run from them). One row per
-- old project and job; given again, a row is replaced. source_path of a copy is
-- that of its import.
CREATE TABLE IF NOT EXISTS cryoem_epu_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  old_project VARCHAR(20) NOT NULL,
  old_job VARCHAR(20) NOT NULL,
  kind VARCHAR(8) NOT NULL,
  state VARCHAR(12) NOT NULL,
  started_at BIGINT NULL,
  ended_at BIGINT NULL,
  source_hash CHAR(64) NULL,
  source_path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  dest_hash CHAR(64) NULL,
  dest_path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  files BIGINT NULL,
  failed BIGINT NULL,
  bytes BIGINT NULL,
  error TEXT NULL,
  loaded_by BIGINT NOT NULL,
  loaded_at BIGINT NOT NULL,
  UNIQUE KEY uq_old (old_project, old_job),
  KEY idx_source (source_hash),
  KEY idx_dest (dest_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cryoem_cs_ai_runs: a chain of cryoSPARC jobs the AI carries on by itself
-- after one confirmed click of the person it acts for, until they stop it or the
-- AI says it is done. Times are milliseconds.
CREATE TABLE IF NOT EXISTS cryoem_cs_ai_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  user_name VARCHAR(200) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  -- running, stopped (by the person) or done (the AI has finished)
  status VARCHAR(8) NOT NULL,
  project_uid VARCHAR(12) NOT NULL DEFAULT '',
  workspace_uid VARCHAR(12) NOT NULL DEFAULT '',
  dataset_id BIGINT NULL,
  export_id BIGINT NULL,
  confirmation VARCHAR(300) NOT NULL,
  clicked_at BIGINT NULL,
  ended_at BIGINT NULL,
  note VARCHAR(2000) NOT NULL DEFAULT '',
  KEY idx_user (user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cryoem_cs_ai_run_steps: what a run queued, one row per export or job. `status`
-- is empty while it goes on; `told_at` once the AI module has been told it ended.
CREATE TABLE IF NOT EXISTS cryoem_cs_ai_run_steps (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  n INT NOT NULL,
  -- export, or the AI job type (class2d, select2d, ...)
  kind VARCHAR(30) NOT NULL,
  export_id BIGINT NULL,
  job_uid VARCHAR(12) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  -- completed, failed, killed or waiting; '' while it goes on
  status VARCHAR(10) NOT NULL DEFAULT '',
  error VARCHAR(1000) NOT NULL DEFAULT '',
  ended_at BIGINT NULL,
  -- a Select 2D: the classes kept (from 0) and why
  keep_classes VARCHAR(2000) NOT NULL DEFAULT '',
  why VARCHAR(2000) NOT NULL DEFAULT '',
  -- an export: its jobs as JSON, [{key, uid, status}]
  jobs TEXT NULL,
  told_at BIGINT NULL,
  tries INT NOT NULL DEFAULT 0,
  next_at BIGINT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_step (run_id, n)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cryoem_cs_ai_run_iterations: every round of a 2D Classification a run tuned:
-- the settings, what came out, why, and the GPU time it took.
CREATE TABLE IF NOT EXISTS cryoem_cs_ai_run_iterations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  -- the run's step of the job
  step_n INT NOT NULL,
  job_uid VARCHAR(12) NOT NULL,
  -- A: removing junk; B: improving the good particles
  stage CHAR(1) NOT NULL,
  -- within its stage, from 1
  n INT NOT NULL,
  -- the tunable settings, as JSON
  params TEXT NULL,
  reason VARCHAR(2000) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  ended_at BIGINT NULL,
  status VARCHAR(10) NOT NULL DEFAULT '',
  -- classes, particles and resolutions, as JSON
  numbers MEDIUMTEXT NULL,
  gpu_seconds BIGINT NOT NULL DEFAULT 0,
  KEY idx_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cryoem_cs_ai_jobs: cryoSPARC jobs the AI chat queued for people, one row per
-- confirmed start: who asked, the words they confirmed with, and the job. A
-- person may have only a few queued or running at a time.
CREATE TABLE IF NOT EXISTS cryoem_cs_ai_jobs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  user_name VARCHAR(200) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  project_uid VARCHAR(12) NOT NULL,
  workspace_uid VARCHAR(12) NOT NULL,
  job_uid VARCHAR(12) NULL,
  type_key VARCHAR(30) NOT NULL,
  job_type VARCHAR(100) NOT NULL,
  origin VARCHAR(8) NOT NULL DEFAULT 'ai',
  status VARCHAR(10) NOT NULL,
  detail VARCHAR(1000) NOT NULL DEFAULT '',
  confirmation VARCHAR(300) NOT NULL,
  plan_id CHAR(32) NOT NULL,
  clicked_at BIGINT NULL,
  answer_id VARCHAR(80) NOT NULL DEFAULT '',
  -- the inputs and settings sent, as JSON
  request TEXT NULL,
  KEY idx_user (user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The Classification view's corrections (backend/cryosparc/fixes.js), made by
-- administrators and developers. They are put over what MFF matched by itself,
-- which stays shown beside them. Nothing in cryoSPARC is changed by them.
-- One row per cryoSPARC project, by its number. A NULL column is not corrected:
-- dataset_ids is a JSON list of cryoem_rd_datasets ids, owner_user_id an MFF
-- account. project_name names the MFF project the cryoSPARC project will go
-- into: projects with the same owner and the same name are one MFF project. It
-- is set only once an owner is set by hand. No MFF project is made from it yet.
-- mff_project_id is the existing MFF project (core's projects) that was picked;
-- project_name is then its title. NULL with a name: a new name, no MFF project yet.
CREATE TABLE IF NOT EXISTS cryoem_cs_project_fixes (
  project_uid VARCHAR(20) NOT NULL PRIMARY KEY,
  dataset_ids TEXT NULL,
  owner_user_id BIGINT NULL,
  validated_at BIGINT NULL,
  validated_by BIGINT NULL,
  validated_by_name VARCHAR(200) NOT NULL DEFAULT '',
  updated_at BIGINT NOT NULL,
  updated_by BIGINT NOT NULL,
  updated_by_name VARCHAR(200) NOT NULL DEFAULT '',
  project_name VARCHAR(120) NULL,
  project_name_at BIGINT NULL,
  project_name_by_name VARCHAR(200) NOT NULL DEFAULT '',
  mff_project_id BIGINT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The MFF account a cryoSPARC user is, where it was set by hand. A row with
-- mff_user_id NULL says the user has no MFF account.
CREATE TABLE IF NOT EXISTS cryoem_cs_account_fixes (
  cs_user_id CHAR(24) NOT NULL PRIMARY KEY,
  cs_login VARCHAR(120) NOT NULL DEFAULT '',
  mff_user_id BIGINT NULL,
  updated_at BIGINT NOT NULL,
  updated_by BIGINT NOT NULL,
  updated_by_name VARCHAR(200) NOT NULL DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Experiments: one experiment is one visit (one microscope session) at one
-- facility. It ties together records the module already has; its own tables
-- hold only what nothing else knows. Removing an experiment removes only these.

-- The facilities staff keep. The first two are added by the module when the
-- table is empty; a facility is retired, never deleted.
CREATE TABLE IF NOT EXISTS cryoem_facilities (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  is_own TINYINT NOT NULL DEFAULT 0,
  -- one microscope per line
  microscopes TEXT NULL,
  -- goes into the methods text as written
  acknowledgement TEXT NULL,
  -- which forms of one facility this one uses
  uses_proposal TINYINT NOT NULL DEFAULT 0,
  uses_report TINYINT NOT NULL DEFAULT 0,
  uses_pato TINYINT NOT NULL DEFAULT 0,
  retired TINYINT NOT NULL DEFAULT 0,
  version INT NOT NULL DEFAULT 1,
  UNIQUE KEY uq_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cryoem_experiments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id BIGINT NOT NULL,
  -- the visit or proposal number
  visit VARCHAR(60) NOT NULL DEFAULT '',
  title VARCHAR(200) NOT NULL DEFAULT '',
  -- 'YYYY-MM-DDTHH:mm', the time at the microscope
  start_at VARCHAR(16) NOT NULL DEFAULT '',
  end_at VARCHAR(16) NOT NULL DEFAULT '',
  microscope VARCHAR(60) NOT NULL DEFAULT '',
  led_by VARCHAR(500) NOT NULL DEFAULT '',
  status VARCHAR(12) NOT NULL DEFAULT 'planning',
  notes TEXT NULL,
  version INT NOT NULL DEFAULT 1,
  -- the visit's eBIC session report (cryoem_session_reports), where there is one
  report_id BIGINT NULL,
  owner_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_facility (facility_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- one sample in one experiment
CREATE TABLE IF NOT EXISTS cryoem_experiment_lines (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT NOT NULL,
  sample_id BIGINT NOT NULL,
  -- the sample in Science (the one place for samples). sample_id above is this
  -- module's own old sample; a line made for a Science sample has
  -- sample_id = 0 - the Science id, which keeps the (experiment, sample) key unique
  science_sample_id BIGINT NULL,
  -- the sample's name when it was added, in case the sample goes
  label VARCHAR(200) NOT NULL DEFAULT '',
  -- '' (not decided), taken, reserve or not_taken
  decision VARCHAR(10) NOT NULL DEFAULT '',
  reason VARCHAR(500) NOT NULL DEFAULT '',
  grid_type VARCHAR(100) NOT NULL DEFAULT '',
  glow_discharge VARCHAR(100) NOT NULL DEFAULT '',
  device VARCHAR(100) NOT NULL DEFAULT '',
  blot_time VARCHAR(40) NOT NULL DEFAULT '',
  blot_force VARCHAR(40) NOT NULL DEFAULT '',
  humidity VARCHAR(40) NOT NULL DEFAULT '',
  temperature VARCHAR(40) NOT NULL DEFAULT '',
  version INT NOT NULL DEFAULT 1,
  -- the sample's eBIC sample proposal for this visit (cryoem_proposals)
  proposal_id BIGINT NULL,
  -- where the grids are: the parcel or dewar, the puck and the slot in it
  shipment_id BIGINT NULL,
  puck VARCHAR(40) NOT NULL DEFAULT '',
  slot VARCHAR(20) NOT NULL DEFAULT '',
  UNIQUE KEY uq_sample (experiment_id, sample_id),
  FOREIGN KEY (experiment_id) REFERENCES cryoem_experiments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- a parcel or dewar of an experiment
CREATE TABLE IF NOT EXISTS cryoem_experiment_shipments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT NOT NULL,
  label VARCHAR(100) NOT NULL DEFAULT '',
  -- 'YYYY-MM-DD'
  sent_on VARCHAR(10) NOT NULL DEFAULT '',
  arrived_on VARCHAR(10) NOT NULL DEFAULT '',
  returned_on VARCHAR(10) NOT NULL DEFAULT '',
  carrier VARCHAR(100) NOT NULL DEFAULT '',
  tracking VARCHAR(100) NOT NULL DEFAULT '',
  notes TEXT NULL,
  -- the same shipment in another system; nothing fills these yet
  outside_system VARCHAR(40) NOT NULL DEFAULT '',
  outside_reference VARCHAR(100) NOT NULL DEFAULT '',
  outside_link VARCHAR(500) NOT NULL DEFAULT '',
  version INT NOT NULL DEFAULT 1,
  KEY idx_experiment (experiment_id),
  FOREIGN KEY (experiment_id) REFERENCES cryoem_experiments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- a dataset of an experiment. It points to the incoming EPU session folder, the
-- Raw data dataset (both may be empty), and holds what a person typed
CREATE TABLE IF NOT EXISTS cryoem_experiment_datasets (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT NOT NULL,
  -- the sample's line, where the dataset is of one sample
  line_id BIGINT NULL,
  -- spa, tomo or screening
  kind VARCHAR(10) NOT NULL DEFAULT 'spa',
  label VARCHAR(200) NOT NULL DEFAULT '',
  session_path VARCHAR(4096) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  -- cryoem_rd_datasets; found through the copy where not chosen
  dataset_id BIGINT NULL,
  -- days typed over what MFF recorded, 'YYYY-MM-DD'
  downloaded_on VARCHAR(10) NOT NULL DEFAULT '',
  copied_on VARCHAR(10) NOT NULL DEFAULT '',
  exported_on VARCHAR(10) NOT NULL DEFAULT '',
  -- JSON: the data collection values a person typed
  typed MEDIUMTEXT NULL,
  -- JSON: { at, values, problems } as last read from the files
  read_values MEDIUMTEXT NULL,
  -- JSON: what the other records last said, kept in case they go
  kept MEDIUMTEXT NULL,
  version INT NOT NULL DEFAULT 1,
  KEY idx_experiment (experiment_id),
  FOREIGN KEY (experiment_id) REFERENCES cryoem_experiments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the final cryoSPARC job a person chose for a dataset, with the figures read of
-- it (kept in case the project goes). Nothing in cryoSPARC is changed
CREATE TABLE IF NOT EXISTS cryoem_experiment_processing (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT NOT NULL,
  dataset_id BIGINT NOT NULL,
  project_uid VARCHAR(20) NOT NULL DEFAULT '',
  workspace_uid VARCHAR(20) NOT NULL DEFAULT '',
  job_uid VARCHAR(20) NOT NULL DEFAULT '',
  job_type VARCHAR(100) NOT NULL DEFAULT '',
  job_title VARCHAR(500) NOT NULL DEFAULT '',
  -- JSON: { at, figures } as last read from cryoSPARC
  figures MEDIUMTEXT NULL,
  chosen_by INT NULL,
  chosen_by_name VARCHAR(200) NOT NULL DEFAULT '',
  UNIQUE KEY uq_dataset (dataset_id),
  KEY idx_experiment (experiment_id),
  KEY idx_job (project_uid, job_uid),
  FOREIGN KEY (experiment_id) REFERENCES cryoem_experiments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the Materials and methods text of an experiment (line_id 0) or of one of its
-- samples. An AI draft that would replace text waits in ai_draft
CREATE TABLE IF NOT EXISTS cryoem_experiment_methods (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT NOT NULL,
  line_id BIGINT NOT NULL DEFAULT 0,
  text MEDIUMTEXT NULL,
  ai_draft MEDIUMTEXT NULL,
  -- the draft being written by the AI module, and who asked: only they collect it
  ai_job VARCHAR(80) NULL,
  ai_job_by INT NULL,
  edited_by INT NULL,
  edited_by_name VARCHAR(200) NOT NULL DEFAULT '',
  -- milliseconds
  edited_at BIGINT NULL,
  version INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_text (experiment_id, line_id),
  FOREIGN KEY (experiment_id) REFERENCES cryoem_experiments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Training examples sent to the AI module's training-data bank
-- (backend/training/). One row per example sent: key is a hash of the
-- cryoSPARC project, job and item (it never leaves the module), example_id the
-- id the example was sent with (the same id again if it has to be sent again).
-- state: sent, or refused (the AI module will not take it; why says so).
CREATE TABLE IF NOT EXISTS cryoem_training_sent (
  example_key CHAR(64) NOT NULL PRIMARY KEY,
  example_id CHAR(36) NOT NULL,
  task VARCHAR(64) NOT NULL,
  state VARCHAR(12) NOT NULL,
  why VARCHAR(500) NOT NULL DEFAULT '',
  -- milliseconds
  at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the jobs whose examples have all been sent or refused: not read again. key:
-- a hash of the cryoSPARC project and job
CREATE TABLE IF NOT EXISTS cryoem_training_jobs (
  job_key CHAR(64) NOT NULL PRIMARY KEY,
  examples INT NOT NULL,
  at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- name 'secret': the module's secret for the session keys (a project's key is
-- an HMAC of its uid, so it is the same each time and leads back to nothing
-- without this secret); name 'actor': the MFF id of the administrator or
-- developer the examples are sent as (the last to open the Classification view)
CREATE TABLE IF NOT EXISTS cryoem_training_state (
  name VARCHAR(40) NOT NULL PRIMARY KEY,
  value VARCHAR(200) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---- Grid boxes: the online version of the paper grid box form. One row per box
-- of grids: whose it is, what sample, what grid, how it was glow discharged and
-- which plunge freezer it was made with. Which puck and position it is stored
-- in is kept by Lab, which holds the box's id; it is not copied here. ----
CREATE TABLE IF NOT EXISTS cryoem_grid_boxes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  -- the number as written on the box, text so that "12a" is fine
  number VARCHAR(40) NOT NULL,
  -- core's user and group
  user_id BIGINT NULL,
  group_id BIGINT NULL,
  -- the sample in Science and its name
  -- as it was when the box was saved, in case the sample goes
  sample_id BIGINT NULL,
  science_sample_id BIGINT NULL,
  sample_name VARCHAR(200) NOT NULL DEFAULT '',
  -- grid type
  hole_size VARCHAR(10) NOT NULL DEFAULT '',
  spacing VARCHAR(10) NOT NULL DEFAULT '',
  mesh VARCHAR(10) NOT NULL DEFAULT '',
  grid_make VARCHAR(20) NOT NULL DEFAULT '',
  grid_make_other VARCHAR(100) NOT NULL DEFAULT '',
  grid_metal VARCHAR(4) NOT NULL DEFAULT '',
  -- glow discharge
  glow_polarity VARCHAR(10) NOT NULL DEFAULT 'negative',
  glow_current_ma DECIMAL(8,2) NULL,
  glow_time_s DECIMAL(8,2) NULL,
  glow_hold_s DECIMAL(8,2) NULL,
  glow_pressure_mbar DECIMAL(8,4) NULL,
  -- vitrobot or gp2, and that device's own settings as JSON (backend/gridboxes/model.js)
  device VARCHAR(12) NOT NULL DEFAULT '',
  device_settings TEXT NULL,
  -- carbon or metal: the side the sample is applied to
  side VARCHAR(10) NOT NULL DEFAULT '',
  notes TEXT NULL,
  -- the real box's colour: a row of cryoem_grid_box_colours; NULL = no colour said (shown grey)
  colour_id BIGINT NULL,
  -- 'standard' (the box with a number) or 'clipped4' (4 clipped grids, known by a name kept in `number`)
  box_type VARCHAR(12) NOT NULL DEFAULT 'standard',
  archived TINYINT NOT NULL DEFAULT 0,
  version INT NOT NULL DEFAULT 1,
  owner_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_number (number),
  KEY idx_sample (sample_id),
  KEY idx_science_sample (science_sample_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The colours a grid box can have (the real boxes come in colours), kept in the
-- CryoEM Setup tab. colour is "#RRGGBB". Removing one leaves its boxes without a colour.
CREATE TABLE IF NOT EXISTS cryoem_grid_box_colours (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(40) NOT NULL,
  colour CHAR(7) NOT NULL,
  version INT NOT NULL DEFAULT 1,
  UNIQUE KEY uq_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row for each time a grid box was cleared (its sample taken off; the box, its grids and their settings
-- stay): what was in it as it was, who cleared it and when. Read only, kept for documentation, and
-- kept when the box is deleted (box_number says which it was).
CREATE TABLE IF NOT EXISTS cryoem_grid_box_clearings (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  box_id BIGINT NOT NULL,
  box_number VARCHAR(40) NOT NULL DEFAULT '',
  -- the box and its four positions as they were (JSON, as the page reads a box)
  snapshot MEDIUMTEXT NOT NULL,
  cleared_by BIGINT NOT NULL,
  cleared_by_name VARCHAR(200) NOT NULL DEFAULT '',
  cleared_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_box (box_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row each time a puck was cleared (every grid box taken out of its wells, back to the pool; the
-- boxes keep their grids and samples): when, who, and which box came out of which place. Read only.
-- The puck itself is Lab's; puck_number says which it was.
CREATE TABLE IF NOT EXISTS cryoem_puck_clearings (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  puck_id BIGINT NOT NULL,
  puck_number VARCHAR(100) NOT NULL DEFAULT '',
  -- JSON list of { position, box_id, box_number }
  removed MEDIUMTEXT NOT NULL,
  cleared_by BIGINT NOT NULL,
  cleared_by_name VARCHAR(200) NOT NULL DEFAULT '',
  cleared_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_puck (puck_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the four grid positions of a box, each with its own conditions
CREATE TABLE IF NOT EXISTS cryoem_grid_box_grids (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  box_id BIGINT NOT NULL,
  position TINYINT NOT NULL,
  -- plunge conditions of this grid (Vitrobot: wait, blot time, blot force)
  wait_s DECIMAL(8,2) NULL,
  blot_s DECIMAL(8,2) NULL,
  blot_force DECIMAL(8,2) NULL,
  -- anything else about how this grid was made
  conditions TEXT NULL,
  -- 1 clipped, 0 unclipped, NULL not said
  clipped TINYINT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  UNIQUE KEY uq_position (box_id, position),
  FOREIGN KEY (box_id) REFERENCES cryoem_grid_boxes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the grid boxes of one sample's line in an experiment
CREATE TABLE IF NOT EXISTS cryoem_experiment_line_boxes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  line_id BIGINT NOT NULL,
  box_id BIGINT NOT NULL,
  -- set when the box is cleared: the sample of this line read the box as it was then (that clearing's
  -- record, cryoem_grid_box_clearings), never the emptied box. NULL: the box as it is now.
  frozen_clearing_id BIGINT NULL,
  UNIQUE KEY uq_line_box (line_id, box_id),
  KEY idx_box (box_id),
  FOREIGN KEY (line_id) REFERENCES cryoem_experiment_lines(id) ON DELETE CASCADE,
  FOREIGN KEY (box_id) REFERENCES cryoem_grid_boxes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---- Tundra screening of an experiment: which grids were looked at, and what
-- was kept to document it. Added by hand for now; TemControl will send the same
-- through Nucleo later (source says which). ----
CREATE TABLE IF NOT EXISTS cryoem_screenings (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT NOT NULL,
  -- the sample's line, where the screening is of one sample
  line_id BIGINT NULL,
  box_id BIGINT NULL,
  -- the box's number as it was, in case the box goes
  box_label VARCHAR(40) NOT NULL DEFAULT '',
  grid_position TINYINT NULL,
  -- the screening dataset of this experiment that was processed (cryoem_experiment_datasets)
  dataset_id BIGINT NULL,
  -- 'YYYY-MM-DD'
  screened_on VARCHAR(10) NOT NULL DEFAULT '',
  -- the magnification used to acquire particles, as written
  magnification VARCHAR(60) NOT NULL DEFAULT '',
  -- how the grid looked: ice, particles, verdict
  outcome VARCHAR(20) NOT NULL DEFAULT '',
  notes TEXT NULL,
  -- hand, or nucleo once TemControl sends them
  source VARCHAR(10) NOT NULL DEFAULT 'hand',
  version INT NOT NULL DEFAULT 1,
  owner_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_experiment (experiment_id),
  FOREIGN KEY (experiment_id) REFERENCES cryoem_experiments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- atlas screenshots, square and hole images of a screening
CREATE TABLE IF NOT EXISTS cryoem_screening_images (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  screening_id BIGINT NOT NULL,
  kind VARCHAR(10) NOT NULL,
  caption VARCHAR(200) NOT NULL DEFAULT '',
  filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(50) NOT NULL,
  width_px INT NOT NULL,
  height_px INT NOT NULL,
  size_bytes INT NOT NULL,
  data LONGBLOB NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_screening (screening_id),
  FOREIGN KEY (screening_id) REFERENCES cryoem_screenings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One grid of an experiment: a grid box's position as used in this experiment.
-- cassette_position: the place in the microscope's cassette (a Krios holds 12),
-- 1 to 12. collected: 1 = data was collected on it, 0 = atlas only, NULL = not
-- said. data_id: the experiment's dataset (cryoem_experiment_datasets, which
-- links the raw folder) that holds its data. The grid's atlas is the atlas
-- picture(s) of its screening record (cryoem_screenings, same experiment, box and
-- position), where an import from the downloaded data puts them.
CREATE TABLE IF NOT EXISTS cryoem_experiment_grids (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT NOT NULL,
  box_id BIGINT NOT NULL,
  grid_position TINYINT NOT NULL,
  cassette_position TINYINT NULL,
  collected TINYINT NULL,
  data_id BIGINT NULL,
  version INT NOT NULL DEFAULT 1,
  UNIQUE KEY uq_grid (experiment_id, box_id, grid_position),
  FOREIGN KEY (experiment_id) REFERENCES cryoem_experiments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The cryoSPARC results of one sample of an experiment. Every update is a new
-- record: the earlier ones stay as the history. A person validates a record
-- (validated_at set) or deletes it. job_uid is the final job; local_job_uid an
-- optional local refinement. figures / local_figures: JSON { at, figures } as
-- read from cryoSPARC (kept in case the project goes). Nothing in cryoSPARC is
-- changed. (cryoem_experiment_processing, one per dataset, is the older form:
-- its rows are still shown, as earlier choices.)
CREATE TABLE IF NOT EXISTS cryoem_experiment_results (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT NOT NULL,
  line_id BIGINT NOT NULL,
  project_uid VARCHAR(20) NOT NULL DEFAULT '',
  workspace_uid VARCHAR(20) NOT NULL DEFAULT '',
  job_uid VARCHAR(20) NOT NULL DEFAULT '',
  job_type VARCHAR(100) NOT NULL DEFAULT '',
  job_title VARCHAR(500) NOT NULL DEFAULT '',
  figures MEDIUMTEXT NULL,
  local_job_uid VARCHAR(20) NOT NULL DEFAULT '',
  local_job_title VARCHAR(500) NOT NULL DEFAULT '',
  local_figures MEDIUMTEXT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  chosen_by INT NULL,
  chosen_by_name VARCHAR(200) NOT NULL DEFAULT '',
  chosen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  validated_by INT NULL,
  validated_by_name VARCHAR(200) NOT NULL DEFAULT '',
  validated_at TIMESTAMP NULL,
  KEY idx_experiment (experiment_id, line_id),
  FOREIGN KEY (experiment_id) REFERENCES cryoem_experiments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
