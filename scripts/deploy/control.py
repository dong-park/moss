#!/usr/bin/env python3
"""Root-only retry and recorded-previous rollback. No arbitrary SHA/tag input."""
import argparse
import json
from pathlib import Path
import sys
import time
from agent import BUSY_EXIT, BUSY_MESSAGE, Busy, Store, deliver, finish, serving, stopped
from release import diagnose, digest, explain, is_web, release_label, require, validate
from runtime import GitHub, Runtime, load_config


def retry(store,github,ident):
    state=store.read()
    require(not state.get('active') and not state.get('paused'),'pause/intervention must be resolved first')
    deployment=github.repo(f'/deployments/{int(ident)}'); manifest=validate(deployment['payload'])
    require(deployment['environment']=='production' and deployment['task']=='deploy','not a verified release request')
    require(manifest['baseline']==state['current']['images'],'baseline changed; run a new compatibility rehearsal')
    require(manifest['sha']==github.main_sha(),'only current main can be retried')
    # New ID reruns every ordinary gate on the host. Do not alter the old terminal result.
    return github.repo('/deployments',{'ref':manifest['sha'],'task':'deploy','environment':'production',
        'auto_merge':False,'required_contexts':[],'production_environment':True,'payload':manifest,
        'description':f'Retry of verified deployment {int(ident)}'})['id']


def rollback_web(store,runtime,github,current,previous):
    """A web release kept the previous server/sync: restore only the previous web image."""
    runtime.prepare_web_rollback(current,previous)
    deployment=github.repo('/deployments',{'ref':current['sha'],'task':'rollback','environment':'production',
        'auto_merge':False,'required_contexts':[],'production_environment':True,
        'payload':dict(previous,rollback_proof=current),'description':'Operator restore of recorded previous web image'})
    ident=deployment['id']; requested=release_label(previous)
    state=store.read()
    state['active']={'id':ident,'manifest':current,'requested':requested,'phase':'rollback','kind':'web','phases':{}}
    store.save(state)
    try:
        runtime.start_web(previous)
        runtime.smoke(previous)
    except Exception as error:
        finish(store,ident,'error',running={'state':'unverified','release':None},requested=requested,
               failure=dict(diagnose(error),phase='rollback'),rollback='failed'); raise
    finish(store,ident,'success',running=serving(previous),rollback='succeeded',requested=requested,
           commit={'current':previous,'previous':None,'paused':True})
    return ident


def rollback(store,runtime,github):
    state=store.read(); current=validate(state['current']); previous=state.get('previous')
    require(previous is not None and not state.get('active'),'no recorded previous release or replacement active')
    if is_web(current): return rollback_web(store,runtime,github,current,previous)
    # The verified evidence retained at deployment avoids the artifact-retention window; it must still
    # match the recorded release's signed digest. GitHub stays required for the rollback record and
    # the previous images' attestation.
    runtime.prepare_rollback(current,previous,evidence=state.get('current_evidence'))
    deployment=github.repo('/deployments',{'ref':current['sha'],'task':'rollback','environment':'production',
        'auto_merge':False,'required_contexts':[],'production_environment':True,
        'payload':dict(previous,rollback_proof=current),'description':'Operator restore of recorded previous image set'})
    ident=deployment['id']; requested=release_label(previous)
    state['active']={'id':ident,'manifest':current,'requested':requested,'phase':'stopping','phases':{}}; store.save(state)
    phase='stopping'
    try:
        runtime.stop()
        value=store.read(); value['active']['phase']=phase='backup'; store.save(value)
        runtime.backup(ident)
        require(runtime.migration_compatible(current),'migration state changed during rollback')
        value=store.read(); value['active']['phase']=phase='rollback'; store.save(value)
        runtime.start_server(previous)
        runtime.start_clients(previous)
        runtime.smoke(previous)
        # Record the ACTUAL post-rollback history; it must still be exactly a rehearsed history.
        require(runtime.migration_compatible(current),'post-rollback migration history not rehearsed')
        observed=getattr(runtime,'observed_migrations',None)
    except Exception as error:
        finish(store,ident,'error',running=stopped(runtime),requested=requested,failure=dict(diagnose(error),phase=phase),
               rollback='failed' if phase=='rollback' else 'not_attempted'); raise
    finish(store,ident,'success',running=serving(previous),rollback='succeeded',requested=requested,
           commit={'current':previous,'previous':None,'paused':True,'current_evidence':None,
                   'current_migrations_sha256':digest(observed) if observed else None})
    return ident


def parse(argv=None):
    parser=argparse.ArgumentParser()
    parser.add_argument('--config',default='/etc/moss-deploy/config.json')
    parser.add_argument('command',choices=['retry','rollback-previous','adopt-slots','restore-current'])
    parser.add_argument('deployment_id',type=int,nargs='?')
    return parser.parse_args(argv)


def main(args=None):
    args=args or parse(); config=load_config(Path(args.config)); store=Store(config['state_dir'])
    with store.lock():
        github=GitHub(config)
        if args.command=='adopt-slots':
            require(args.deployment_id is None,'adopt-slots takes no target')
            from slots import SlotRuntime, adopt
            print(adopt(store,SlotRuntime(config,github),args.config))
            return
        slots_layout=config.get('layout')=='slots'
        if slots_layout:
            from slots import SlotRuntime, rollback_slots
            runtime=SlotRuntime(config,github)
        else:
            runtime=Runtime(config,github)
        if args.command=='restore-current':
            require(args.deployment_id is None,'restore-current takes no target')
            require(slots_layout,'restore-current requires slots layout')
            from slots import restore_current
            restore_current(store,runtime,github)
            print('Restored current release; automation remains paused')
            return
        if args.command=='retry':
            require(args.deployment_id is not None,'retry requires an existing deployment ID')
            print(retry(store,github,args.deployment_id))
        else:
            require(args.deployment_id is None,'rollback takes no arbitrary target')
            print(rollback_slots(store,runtime,github) if slots_layout else rollback(store,runtime,github))
        require(deliver(store,github),'result recorded locally; GitHub delivery pending (see status)')

def run(argv=None):
    args=parse(argv)
    try:
        main(args)
    except Busy:
        print(BUSY_MESSAGE,file=sys.stderr); return BUSY_EXIT
    except Exception as error:
        print('Operator action failed closed: '+explain(diagnose(error))+'. Inspect `agent.py status` and the runbook.',
              file=sys.stderr)
        return 1
    return 0


if __name__=='__main__':
    sys.exit(run())
