#!/usr/bin/env python3
"""One-time script: the import and copy jobs of the old CREMP, for the EPU tab.

Reads the old jobs from the ported Nucleo storage (read-only: nothing in it is
ever written), matches them to what the app knows (the sessions found by the EPU
scan and the Raw data datasets), and fills the EPU tab's table of past events.
Display only: nothing is run from them, and the old CREMP projects are not
brought into MFF. Many jobs will match nothing; they are still shown, under
"Other past events", unless --only-matched is given.

Run as a user who may read the storage and use the module's database:

  python3 -I tools/epu_history_from_old_cremp.py --storage <old CREMP storage folder of one user> \
      --db <the module's database> [--socket <MariaDB socket>] [--out events.json] [--apply]

Without --apply it only reads, matches and reports (and writes --out if given).
With --apply it also writes the rows into cryoem_epu_events (INSERT ... ON
DUPLICATE KEY UPDATE, so running it again changes nothing). The same file can be
read in by hand with the tab's "Read old CREMP events…" button.

Storage layout (CREMP's adopt): <storage>/P<n>_<name>_<date>/J<n>/{job.json,
params.json,outputs.json}. Only task import_epu and copy_epu are used; a copy
with dry_run true is not counted.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

FORMAT = 'cryoem_epu_history'
STATES = ('succeeded', 'failed', 'cancelled')
TASKS = {'import_epu': 'import', 'copy_epu': 'copy'}


def sha(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def load(path):
    try:
        with open(path, encoding='utf-8') as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def clean_path(value):
    if not isinstance(value, str) or not value.startswith('/') or '\0' in value:
        return None
    parts = [p for p in value.split('/') if p and p != '.']
    if '..' in parts:
        return None
    return '/' + '/'.join(parts) if parts else None


def read_jobs(storage):
    """Every import_epu and copy_epu job in the storage: (events, notes)."""
    jobs = {}
    notes = {'dry_runs': 0, 'other_state': 0, 'no_source': 0, 'unreadable': 0}
    for project in sorted(os.listdir(storage)):
        project_dir = os.path.join(storage, project)
        if not re.match(r'^P\d+', project) or not os.path.isdir(project_dir):
            continue
        for name in sorted(os.listdir(project_dir)):
            job_dir = os.path.join(project_dir, name)
            if not re.match(r'^J\d+$', name) or not os.path.isdir(job_dir):
                continue
            job = load(os.path.join(job_dir, 'job.json'))
            params = load(os.path.join(job_dir, 'params.json'))
            if not isinstance(job, dict) or not isinstance(params, dict):
                notes['unreadable'] += 1
                continue
            task = TASKS.get(job.get('task'))
            if not task:
                continue
            old = ((job.get('origin') or {}).get('data') or {}).get('old_project') or re.match(r'^(P\d+)', project).group(1)
            outputs = load(os.path.join(job_dir, 'outputs.json')) or {}
            jobs[(old, name)] = {'job': job, 'params': params, 'results': outputs.get('results') or {}, 'task': task, 'project': old}
    events = []
    for (old, name), item in jobs.items():
        job, params, task = item['job'], item['params'], item['task']
        if job.get('state') not in STATES:
            notes['other_state'] += 1
            continue
        if task == 'copy' and params.get('dry_run') is True:
            notes['dry_runs'] += 1
            continue
        event = {'project': old, 'job': name, 'kind': task, 'state': job['state'],
                 'started': job.get('started'), 'ended': job.get('ended')}
        if task == 'import':
            dirs = params.get('source_dirs')
            event['source'] = clean_path(dirs[0] if isinstance(dirs, list) and dirs else dirs)
        else:
            parent = jobs.get((old, str(params.get('source_import_job'))))
            dirs = parent['params'].get('source_dirs') if parent else None
            event['source'] = clean_path(dirs[0] if isinstance(dirs, list) and dirs else dirs)
            event['dest'] = clean_path(params.get('dest_dir'))
            results = item['results']
            stats = results.get('copyStats') if isinstance(results.get('copyStats'), dict) else {}
            event['files'] = results.get('copied_files')
            event['failed'] = results.get('failed_files')
            event['bytes'] = stats.get('bytesCopied')
            if not event['dest']:
                continue
        if not event.get('source'):
            notes['no_source'] += 1
        if job['state'] == 'failed' and job.get('error'):
            event['error'] = str(job['error'])[:900]
        events.append({k: v for k, v in event.items() if v is not None})
    return events, notes


def quote(value):
    if value is None:
        return 'NULL'
    if isinstance(value, (int, float)):
        return str(int(value))
    text = str(value).replace('\0', '').replace('\x1a', '').replace('\\', '\\\\').replace("'", "\\'")
    return "'" + text + "'"


def millis(text):
    if not isinstance(text, str):
        return None
    try:
        return int(datetime.fromisoformat(text.replace('Z', '+00:00')).timestamp() * 1000)
    except ValueError:
        return None


def mariadb(args, sql, want_rows=False):
    command = ['mariadb', '--batch', '--skip-column-names']
    if args.socket:
        command += ['--socket', args.socket]
    command.append(args.db)
    done = subprocess.run(command, input=sql, capture_output=True, text=True)
    if done.returncode != 0:
        sys.exit('The database said: ' + done.stderr.strip())
    return [line for line in done.stdout.splitlines() if line] if want_rows else None


def known_hashes(args):
    sessions = set(mariadb(args, 'SELECT path_hash FROM cryoem_epu_sessions WHERE gone_since IS NULL;', True))
    datasets = set(mariadb(args, 'SELECT path_hash FROM cryoem_rd_datasets WHERE loose = 0 AND gone_since IS NULL;', True))
    return sessions, datasets


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--storage', required=True, help='the ported Nucleo storage of the user (read only)')
    parser.add_argument('--db', help="the module's database; without it nothing is matched or written")
    parser.add_argument('--socket', help='MariaDB socket, if not the default')
    parser.add_argument('--out', help='write the events as a file the tab can read in')
    parser.add_argument('--apply', action='store_true', help='write the rows into cryoem_epu_events')
    parser.add_argument('--only-matched', action='store_true', help='keep only events that match a session or a dataset')
    parser.add_argument('--user-id', type=int, default=0, help='the MFF user number recorded as having loaded them')
    args = parser.parse_args()
    if args.apply and not args.db:
        sys.exit('--apply needs --db.')

    events, notes = read_jobs(args.storage)
    print(f"{len(events)} import and copy events read; left out: {notes['dry_runs']} dry runs, "
          f"{notes['other_state']} not finished, {notes['unreadable']} unreadable folders")

    matched = 0
    if args.db:
        sessions, datasets = known_hashes(args)
        keep = []
        for e in events:
            hit_source = bool(e.get('source')) and sha(e['source']) in sessions
            hit_dest = bool(e.get('dest')) and sha(e['dest']) in datasets
            e['_match'] = 'session' if hit_source else ('dataset' if hit_dest else '')
            if e['_match']:
                matched += 1
            if e['_match'] or not args.only_matched:
                keep.append(e)
        by_kind = {k: sum(1 for e in events if e['_match'] and e['kind'] == k) for k in ('import', 'copy')}
        print(f'{matched} match what the app knows ({by_kind["import"]} imports to a scanned session, '
              f'{by_kind["copy"]} copies to a Raw data dataset or a session); the rest have no folder here and are kept as past events.')
        events = keep
    for e in events:
        e.pop('_match', None)

    if args.out:
        with open(args.out, 'w', encoding='utf-8') as handle:
            json.dump({'format': FORMAT, 'version': 1, 'events': events}, handle, indent=1)
        os.chmod(args.out, 0o600)
        print(f'written to {args.out}')

    if args.apply:
        now = int(datetime.now(timezone.utc).timestamp() * 1000)
        rows = []
        for e in events:
            rows.append('(' + ', '.join([
                quote(e['project']), quote(e['job']), quote(e['kind']), quote(e['state']), quote(millis(e.get('started'))),
                quote(millis(e.get('ended'))), quote(sha(e['source']) if e.get('source') else None), quote(e.get('source')),
                quote(sha(e['dest']) if e.get('dest') else None), quote(e.get('dest')), quote(e.get('files')), quote(e.get('failed')),
                quote(e.get('bytes')), quote(e.get('error')), quote(args.user_id), quote(now)]) + ')')
        columns = ('old_project, old_job, kind, state, started_at, ended_at, source_hash, source_path, dest_hash, dest_path, '
                   'files, failed, bytes, error, loaded_by, loaded_at')
        update = ', '.join(f'{c} = VALUES({c})' for c in columns.split(', ')[2:])
        for start in range(0, len(rows), 200):
            mariadb(args, f"INSERT INTO cryoem_epu_events ({columns}) VALUES\n" + ',\n'.join(rows[start:start + 200]) +
                    f"\nON DUPLICATE KEY UPDATE {update};")
        print(f'{len(rows)} rows written into cryoem_epu_events (a second run changes nothing).')
    else:
        print('Nothing was written to the database (no --apply).')


if __name__ == '__main__':
    main()
