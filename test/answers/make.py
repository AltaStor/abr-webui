# SPDX-License-Identifier: Apache-2.0
# Copyright © 2026 Norvitex OÜ (AltaStor.com)
"""Writes world.json: what the server answers for a catalog with every kind of job, session, host and VM state.

The server's own functions make the answers, on a catalog in memory. Run it again when an answer changes shape:

    cd ../abr-core && MONGODB_URI= TZ=UTC .venv/bin/python ../abr-webui/test/answers/make.py
"""

import json
import os
import random
import sys
import uuid
from pathlib import Path
from unittest.mock import patch

os.environ["MONGODB_URI"] = ""
# The same IDs each time, so that the next world.json differs only where an answer does
_IDS = random.Random(1)
uuid.uuid4 = lambda: uuid.UUID(int=_IDS.getrandbits(128), version=4)
sys.path.insert(0, os.environ.get("ABR_CORE_ROOT") or os.getcwd())

from python.srv.api.dashboard import get_dashboard_summary  # noqa: E402
from python.srv.core.mongo_db_wrapper import BACKUPS, HYPERVISORS, JOBS, REPOSITORIES, RESOURCES_BY_HV, TASKS  # noqa: E402
from python.srv.services import auth_service  # noqa: E402
from python.srv.services.engine import (  # noqa: E402
    backup_tree,
    inventory_records,
    inventory_tree,
    job_create,
    job_views,
    repository_records,
    restore_start,
    session_records,
)

STAMP = "2026-12-28T09:00:00+00:00"
VM = "4221aaaa-0000-4000-8000-00000000000"
HYPERV_VM = "6e1b8f0e-0000-4000-8000-00000000000"
PASSPHRASE = "Correct-Horse-Battery-9-Staple!x"
WITHOUT_VM = ("config-backup", "inventory-backup", "repository-rebuild")


def inventory(inventory_id, name, kind, hosts, vms):
    HYPERVISORS[inventory_id] = {
        "id": inventory_id, "name": name, "type": kind, "kind": kind, "status": "available", "host": "192.0.2.10",
        "address": "192.0.2.10", "created_at": STAMP, "last_discovery_at": STAMP, "metadata": {"address": "192.0.2.10"},
    }  # fmt: skip
    resources = {}
    for host, status in hosts:
        payload = {} if status is None else {"status": status}
        resources[("host", host)] = {"resource_type": "host", "external_id": host, "name": host, "payload": payload, "discovered_at": STAMP}
    for vm_id, vm_name, host, state in vms:
        payload = {"power_state": state, "host": host, "num_cpu": 2, "memory_mb": 2048}
        resources[("virtual_machine", vm_id)] = {
            "resource_type": "virtual_machine", "external_id": vm_id, "name": vm_name, "payload": payload, "discovered_at": STAMP,
        }  # fmt: skip
    RESOURCES_BY_HV[inventory_id] = resources


def job_named(name):
    return next(job for job in JOBS.values() if job["name"] == name)


def catalog():
    for store in (BACKUPS, HYPERVISORS, JOBS, REPOSITORIES, RESOURCES_BY_HV, TASKS):
        store.clear()
    # Both clusters number their VMs from 100
    inventory("inv-pve-a", "pve-a", "proxmox-ve", [("pve-a1", "connected")], [("100", "dns", "pve-a1", "running"), ("101", "mail", "pve-a1", "paused")])
    inventory("inv-pve-b", "pve-b", "proxmox-ve", [("pve-b1", "unavailable")], [("100", "web", "pve-b1", "running"), ("102", "db", "pve-b1", "stopped")])
    inventory("inv-hv", "hv-cluster", "hyper-v", [("HV1", "connected"), ("HV2", "unavailable")], [
        (HYPERV_VM + "1", "files", "HV1", "Running"), (HYPERV_VM + "2", "print", "HV1", "Paused"),
        (HYPERV_VM + "3", "wsus", "HV2", "Saved"), (HYPERV_VM + "4", "lab", "HV2", "Off"),
    ])  # fmt: skip
    inventory("inv-vc", "vcenter", "vsphere", [("esx1", "connected"), ("esx2", "maintenance"), ("esx3", "notResponding"), ("esx4", None)], [
        (VM + "1", "sql", "esx1", "poweredOn"), (VM + "2", "app", "esx2", "poweredOff"),
        (VM + "3", "legacy", "esx3", "suspended"), (VM + "4", "retired", "esx1", "poweredOff"), (VM + "5", "new", "esx4", "somethingNew"),
    ])  # fmt: skip
    account = {"server": "nas.example", "share": "backups", "username": "NAS\\backup", "password": "secret", "host_username": "NAS\\hosts", "host_password": "secret"}
    for repository_id, name in (("repo-1", "Repo One"), ("repo-2", "Repo Two")):
        REPOSITORIES[repository_id] = {
            "id": repository_id, "name": name, "type": "smb", "metadata": dict(account), "path": f"/tmp/{repository_id}",
            "status": "available", "created_at": STAMP,
        }  # fmt: skip


SYNTHETIC = {"type": "weekly", "time": "22:00", "days": ["sat"], "timezone": "UTC", "enabled": True}
AT = {"timezone": "UTC", "enabled": True}


def backup_job(name, inventory_id, vms, schedule, **more):
    payload = {"name": name, "inventory_id": inventory_id, "vms": vms, "repo_id": "repo-1", "schedule": schedule, "synthetic_full_schedule": SYNTHETIC}
    return job_create.create_backup_job({**payload, **more})


def point(point_id, job, vm_id, inventory_id, created_at, **more):
    BACKUPS[point_id] = {
        "id": point_id, "chain_id": f"chain-{point_id}", "job_id": job["id"], "job_name": job["name"], "vm_id": vm_id,
        "vm_name": RESOURCES_BY_HV[inventory_id][("virtual_machine", vm_id)]["name"], "inventory_id": inventory_id,
        "inventory_name": HYPERVISORS[inventory_id]["name"], "repository_id": "repo-1", "repository_name": "Repo One",
        "repository_type": "smb", "created_at": created_at, "point_type": "full", "execution_type": "full",
        "status": "available", "size_bytes": 5 * 1024**3, "consistency": "quiesced", **more,
    }  # fmt: skip


def jobs():
    backup_job("pve-b nightly", "inv-pve-b", ["100"], {"type": "daily", "time": "23:30", **AT})
    backup_job("every 15 minutes", "inv-pve-a", ["100", "101"], {"type": "periodic", "interval_minutes": 15, **AT})
    backup_job("pve options", "inv-pve-a", ["101"], {"type": "daily", "time": "23:00", **AT}, task_parameters={"pve_unchanged_stopped_vm": "skip", "pve_bandwidth_limit_mib": 40})
    backup_job("every hour", "inv-vc", ["sql"], {"type": "periodic", "interval_minutes": 60, **AT})
    backup_job("every 4 hours", "inv-vc", ["sql"], {"type": "periodic", "interval_minutes": 240, **AT})
    backup_job("every 6 hours", "inv-vc", ["sql"], {"type": "periodic", "interval_minutes": 360, **AT})
    backup_job("every 90 minutes", "inv-vc", ["sql"], {"type": "periodic", "interval_minutes": 90, **AT})
    backup_job("monthly", "inv-vc", ["sql", "app"], {"type": "monthly", "time": "03:00", "day_of_month": 17, **AT})
    backup_job("cron", "inv-vc", ["app"], {"type": "cron", "expression": "15 2 * * 1-5", **AT})
    backup_job("weekly in tallinn", "inv-hv", ["files"], {"type": "weekly", "time": "01:00", "days": ["mon", "thu"], "timezone": "Europe/Tallinn", "enabled": True})
    backup_job("sunday and friday", "inv-hv", ["print", "files"], {"type": "weekly", "time": "01:00", "days": ["fri", "sun"], **AT})
    backup_job("hyper-v chosen", "inv-hv", ["files"], {"type": "daily", "time": "01:00", **AT}, task_parameters={"on_quiesce_failure": "fail", "hyperv_consistency": "application"})
    backup_job("vsphere crash", "inv-vc", ["sql"], {"type": "daily", "time": "01:00", **AT}, task_parameters={"on_quiesce_failure": "crash_consistent", "app_aware": True, "compression_level": 7})
    backup_job("by hand", "inv-vc", ["sql"], None)
    backup_job("disabled", "inv-vc", ["sql"], {"type": "daily", "time": "04:00", "timezone": "UTC", "enabled": False})
    backup_job("both fulls", "inv-vc", ["sql"], {"type": "daily", "time": "05:00", **AT}, active_full_schedule={"type": "monthly", "time": "06:00", "day_of_month": 1, **AT})
    backup_job("encrypted", "inv-vc", ["sql"], {"type": "daily", "time": "05:00", **AT}, task_parameters={"encryption_enabled": True, "encryption_key": PASSPHRASE}, gfs={"weekly": 4, "monthly": 6, "yearly": 1}, retention_min_fulls=3)
    backup_job("vm gone", "inv-vc", ["new", "app"], {"type": "daily", "time": "02:00", **AT})

    nightly, source = job_named("pve-b nightly"), job_named("every 6 hours")
    point("point-pve-b", nightly, "100", "inv-pve-b", "2026-12-28T08:30:00+00:00")
    point("point-sql", source, VM + "1", "inv-vc", "2026-12-28T06:00:00+00:00")

    copy = {"source_job_ids": [source["id"]], "repo_id": "repo-2", "synthetic_full_schedule": SYNTHETIC}
    job_create.create_backup_copy_job({"name": "copy monthly", "copy_mode": "periodic", "schedule": {"type": "monthly", "time": "06:00", "day_of_month": 2, **AT}, **copy})
    job_create.create_backup_copy_job({"name": "copy immediate", "copy_mode": "immediate", **copy, "copy_window": [{"days": ["mon", "tue"], "start": "20:00", "end": "24:00", "timezone": "UTC"}]})
    job_create.create_backup_copy_job({"name": "copy after a job", "copy_mode": "periodic", "run_after_job": source["name"], "vms": ["sql"], **copy})
    replica = {"source_job": source["name"], "target_inventory_id": "inv-vc", "target_host": "esx1", "target_datastore": "ds1", "replica_name": "sql-replica"}
    job_create.create_replication_job({"name": "replica monthly", "schedule": {"type": "monthly", "time": "07:00", "day_of_month": 3, **AT}, **replica})
    job_create.create_config_backup_job({"name": "configuration", "repo_ids": ["repo-1"], "schedule": {"type": "daily", "time": "03:15", **AT}, "password": PASSPHRASE})
    # Its VM has left the inventory since
    del RESOURCES_BY_HV["inv-vc"][("virtual_machine", VM + "4")]


def sessions():
    nightly = job_named("pve-b nightly")
    states = [
        ("backup", "completed"), ("backup", "completed_with_warnings"), ("backup", "failed"), ("backup", "cancelled"),
        ("backup", "running"), ("backup", "queued"), ("restore", "completed"), ("verify", "completed"), ("delete", "completed"),
        ("replication", "completed"), ("file_browse", "completed"), ("config-backup", "completed"), ("inventory-backup", "completed"),
        ("repository-rebuild", "completed_with_warnings"),
    ]  # fmt: skip
    for number, (task_type, status) in enumerate(states):
        TASKS[f"task-{number}"] = {
            "id": f"task-{number}", "task_type": task_type, "status": status, "job_id": nightly["id"] if task_type == "backup" else None,
            "resource_type": "virtual_machine" if task_type not in WITHOUT_VM else None, "resource_external_id": "100", "run_id": f"run-{number}", "created_at": f"2026-12-28T08:{number:02}:00+00:00",
            "updated_at": f"2026-12-28T08:{number:02}:30+00:00", "parameters": {"repository_id": "repo-1", "vm_name": "web"}, "logs": [], "warnings": [],
            "result": {} if status in ("running", "queued") else {"finished_at": f"2026-12-28T08:{number:02}:30+00:00"},
        }  # fmt: skip


if __name__ == "__main__":
    catalog()
    with (
        patch.object(inventory_tree, "_ensure_hosts_reach_repository"),
        # The catalog has no datastores to plan the first run of the replica with
        patch.object(restore_start, "plan_restore_session", return_value=({"parameters": {"target_host_name": "esx1", "target_datastore_name": "ds1"}}, None, None)),
    ):
        jobs()
    sessions()
    answers = {
        "/inventories": {"items": inventory_records.list_inventory_records()},
        "/repositories": {"items": repository_records.list_repository_records()},
        "/jobs": {"items": [job_views.job_to_dto(job) for job in JOBS.values()]},
        "/inventories/vms/tree": {"nodes": inventory_tree.list_inventory_vm_tree()},
        "/backups": {"items": backup_tree.list_backup_chains()},
        "/sessions": session_records.list_sessions_page(limit=100),
        # Its recent jobs say how long ago they ran, which is another time in each recording; the console has no use for them
        "/dashboard/summary": get_dashboard_summary().model_dump(mode="json", exclude={"recent_jobs"}),
        "/auth/me": auth_service.whoami(
            auth_service.create_user({"name": "admin", "password": PASSPHRASE, "role": "administrator"})["id"]
        ),
    }
    lists = {path: next(key for key, value in answer.items() if isinstance(value, list)) for path, answer in answers.items()}
    # An item to a line, so that a change of the answers can be read as a diff
    lines = [
        json.dumps(path) + ": {" + json.dumps(key) + ": [\n" + ",\n".join(json.dumps(item, default=str) for item in answers[path][key]) + "\n]"
        + "".join(f", {json.dumps(name)}: {json.dumps(value)}" for name, value in answers[path].items() if name != key) + "}"
        for path, key in lists.items()
    ]  # fmt: skip
    (Path(__file__).parent / "world.json").write_text(
        ("{\n" + ",\n".join(lines) + "\n}\n").replace(str(Path.home()), "/opt"), encoding="utf-8"
    )
