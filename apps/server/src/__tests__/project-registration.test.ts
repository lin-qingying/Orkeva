import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitPort } from '@orkeva/core';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { LocalWorkspaceFs } from '../infrastructure/fs/workspace-fs.js';
import { ProjectService } from '../services/project-service.js';
import { createProjectRoutes } from '../routes/projects.js';
import type { LocalGitClient } from '../infrastructure/git/git-client.js';
import { ProjectRegistrationResponseSchema, type Project } from '@orkeva/shared';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-project-reg-')));
  vi.stubEnv('ORKEVA_DATA_DIR', path.join(root, 'data'));
  const { db, dbPath } = openSqliteDatabase();
  vi.unstubAllEnvs();
  cleanups.push(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const repo = new SqliteProjectRepository(db);
  const workspace = new LocalWorkspaceFs();
  const git: GitPort = { getStatus: vi.fn(async () => ({ isGitRepo: false, dirtyCount: 0, ahead: 0, behind: 0 })),
    listChangedFiles: vi.fn(async () => []), getUnifiedDiff: vi.fn(async () => '') };
  const service = new ProjectService(repo, workspace, git);
  const route = createProjectRoutes(service, workspace, git as LocalGitClient);
  const post = (repoPath: string, name: string, description: string) => route.request('/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoPath, name, description }),
  });
  const dir = (name: string) => { const p = path.join(root, name); fs.mkdirSync(p); return p; };
  const alias = (to: string, name: string) => {
    const p = path.join(root, name);
    fs.symlinkSync(to, p, process.platform === 'win32' ? 'junction' : 'dir');
    return p;
  };
  return { repo, service, post, dir, alias, git, workspace, dbPath };
}

describe('project directory registration', () => {
  it('keeps the selected path and distinguishes created, same metadata duplicate and conflicting metadata without changing the record', async () => {
    const { repo, post, dir, alias } = setup();
    const physical = dir(process.platform === 'win32' ? '项目 é' : '项目 é ');
    const picked = alias(physical, 'picked link');
    const first = await post(picked, 'Requested name', 'Original memo');
    expect(first.status).toBe(201);
    const created = ProjectRegistrationResponseSchema.parse(await first.json());
    expect(created).toMatchObject({ disposition: 'created', requestedPath: picked, resolvedPath: picked,
      project: { repoPath: picked, name: 'Requested name', description: 'Original memo' } });
    const identical = await post(physical, 'Requested name', 'Original memo');
    const conflict = await post(physical, 'Never update this', 'Never replace this');
    expect([identical.status, conflict.status]).toEqual([200, 200]);
    for (const response of [identical, conflict]) {
      expect(await response.json()).toMatchObject({ disposition: 'existing', requestedPath: physical,
        project: created.project });
    }
    expect(repo.list()).toHaveLength(1);
    expect(repo.list()[0]).toMatchObject({ repoPath: picked, name: 'Requested name', description: 'Original memo' });
  });

  it('atomically chooses one winner for concurrent aliases across independent services and SQLite connections', async () => {
    const { repo, post, dir, alias, workspace, git, dbPath } = setup();
    const secondDb=new DatabaseSync(dbPath);
    try {
    const otherRepo=new SqliteProjectRepository(secondDb);
    const otherService=new ProjectService(otherRepo,workspace,git);
    const otherRoute=createProjectRoutes(otherService,workspace,git as LocalGitClient);
    const physical=dir('race actual'), picked=alias(physical,'race alias');
    const otherPost=otherRoute.request('/',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({repoPath:picked,name:'Second',description:'Second memo'})});
    const responses=await Promise.all([post(physical,'First','First memo'),otherPost]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,201]);
    const results=await Promise.all(responses.map(async r=>ProjectRegistrationResponseSchema.parse(await r.json())));
    expect(new Set(results.map(r=>r.project.id)).size).toBe(1);
    expect(new Set(results.map(r=>r.disposition))).toEqual(new Set(['existing','created']));
    expect(repo.list()).toHaveLength(1);
    const winner=results.find(r=>r.disposition==='created')!;
    expect(repo.list()[0]).toMatchObject({name:winner.project.name,description:winner.project.description});
    } finally {secondDb.close();}
  });

  it('resolves a pre-upgrade registered alias without rewriting the stored path', async () => {
    const {repo,service,post,dir,alias}=setup();
    const physical=dir('legacy real'), picked=alias(physical,'legacy link');
    const record:Project={id:'legacy',name:'Legacy project',repoPath:picked,description:'Legacy memo',instructions:'',defaultModel:'',
      pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1};
    repo.save(record);
    await service.listProjects();
    await vi.waitFor(()=>expect(repo.hasDirectoryIdentity(record)).toBe(true));
    const result=await post(physical,'Do not mutate','Do not mutate');
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({disposition:'existing',project:record});
    expect(repo.list()).toHaveLength(1);
  });

  it('confirms the recorded project and directory without changing its registration', async () => {
    const { repo, service, post, dir, workspace } = setup();
    const root = dir('attachment source');
    const { project } = ProjectRegistrationResponseSchema.parse(await (await post(root, 'Source', '')).json());
    const recorded = repo.getAttachmentRootIdentity(project)!;
    expect(await service.requireAttachmentRoot(project.id, project.createdAt)).toBe(recorded.canonicalPath);
    await expect(service.requireAttachmentRoot(project.id, project.createdAt + 1)).rejects.toThrow();
    const refreshed = { ...recorded, canonicalPath: recorded.canonicalPath + '-changed' };
    repo.indexDirectory(project, refreshed);
    vi.spyOn(workspace, 'resolveDirectoryIdentity').mockResolvedValue(refreshed);
    await expect(service.requireAttachmentRoot(project.id, project.createdAt)).rejects.toThrow();
    expect(repo.getAttachmentRootIdentity(project)).toEqual(recorded);
  });

  it('uses filesystem authority, not global case folding', async () => {
    const {repo,post,dir}=setup();
    const upper=dir('CaseName'), lower=path.join(path.dirname(upper),'casename');
    const first=await post(upper,'One','First');
    expect(first.status).toBe(201);
    const caseAlias=fs.existsSync(lower);
    if(!caseAlias)fs.mkdirSync(lower);
    const second=await post(lower,'Two','Second');
    expect(second.status).toBe(caseAlias?200:201);
    expect(repo.list()).toHaveLength(caseAlias?1:2);
  });

  it('never resolves unrelated stored directories during registration, even an inaccessible legacy UNC', async () => {
    const {repo,post,dir,workspace}=setup();
    const physical=dir('new selected directory');
    const old = (i:number):Project => ({id:'unknown-'+i,name:'Old fixture '+i,repoPath:i===0?'\\\\synthetic-offline\\share': '/unrelated/legacy-'+i,
      description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1});
    for(let i=0;i<120;i++)repo.save(old(i));
    const resolve=workspace.resolveDirectoryIdentity.bind(workspace);
    const visits:string[]=[];
    vi.spyOn(workspace,'resolveDirectoryIdentity').mockImplementation(async requested => {
      visits.push(requested);
      if(requested!==physical) return new Promise(()=>{}); // Stalled, never returns.
      return resolve(requested);
    });
    const first=await post(physical,'New','Memo');
    expect(first.status).toBe(201);
    expect(visits).toEqual([physical,physical]);
    const duplicate=await post(physical,'Different','Do not update');
    expect(duplicate.status).toBe(200);
    expect(visits).toEqual([physical,physical,physical]);
    expect(repo.list()).toHaveLength(121);
  });

  it('does not block new registrations on bounded startup indexing of legacy offline projects', async () => {
    const {repo,service,post,dir,workspace}=setup();
    const physical=dir('selected');
    for(let i=0;i<80;i++)repo.save({id:'offline-'+i,name:'Old '+i,repoPath:'\\\\synthetic-offline\\share-'+i,
      description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1});
    const resolve=workspace.resolveDirectoryIdentity.bind(workspace);
    const visits:string[]=[];
    vi.spyOn(workspace,'resolveDirectoryIdentity').mockImplementation(async requested=>{
      visits.push(requested);
      return requested===physical?resolve(requested):new Promise(()=>{});
    });
    await service.listProjects();
    await vi.waitFor(()=>expect(visits).toHaveLength(2));
    const response=await post(physical,'New selected project','Memo');
    expect(response.status).toBe(201);
    expect(visits.slice(2)).toEqual([physical,physical]);
    expect(repo.list()).toHaveLength(81);
  });

  it.each([false,true])('drains more than 64 online legacy records even when one worker is stalled (%s)', async offline => {
    const {repo,service,post,dir,alias,workspace}=setup();
    const online:Project[]=[];
    const old=(i:number,repoPath:string):Project=>({id:'legacy-'+String(i).padStart(3,'0'),name:'Old '+i,repoPath,
      description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1});
    const offlinePath='\\\\synthetic-offline\\migration';
    if(offline)repo.save(old(0,offlinePath));
    for(let i=1;i<=70;i++){
      const record=old(i,dir('online '+i));online.push(record);repo.save(record);
    }
    const target=dir('last alias physical'), record=old(71,alias(target,'last legacy alias'));
    online.push(record);repo.save(record);
    const resolve=workspace.resolveDirectoryIdentity.bind(workspace);
    const visits:string[]=[];
    vi.spyOn(workspace,'resolveDirectoryIdentity').mockImplementation(async requested=>{
      visits.push(requested);
      return requested===offlinePath?new Promise(()=>{}):resolve(requested);
    });
    await service.listProjects();
    await vi.waitFor(()=>expect(online.every(project=>repo.hasDirectoryIdentity(project))).toBe(true),{timeout:5000,interval:25});
    expect(visits.filter(p=>p===offlinePath).length).toBe(offline?1:0);
    expect(visits.filter(p=>p!==offlinePath)).toHaveLength(online.length);
    const duplicate=await post(target,'Never replace','Never replace');
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({disposition:'existing',project:{id:record.id,repoPath:record.repoPath}});
  },10000);

  it('revalidates indexed aliases instead of treating a historical canonical path as current identity',async()=>{
    const {repo,post,dir,alias}=setup();
    const original=dir('original target'), replacement=dir('replacement target');
    const picked=alias(original,'picked alias');
    const first=await post(picked,'Original alias','Memo');
    expect(first.status).toBe(201);
    fs.renameSync(picked,path.join(path.dirname(picked),'retired alias'));
    alias(replacement,'picked alias');
    const second=await post(original,'Original physical','Other');
    expect(second.status).toBe(201);
    const third=await post(replacement,'Do not overwrite alias','Other');
    expect(third.status).toBe(200);
    expect(await third.json()).toMatchObject({disposition:'existing',project:{repoPath:picked,name:'Original alias',description:'Memo'}});
    expect(repo.list()).toHaveLength(2);
  });

  it.skipIf(process.platform === 'win32')('preserves a literal trailing space in a selected POSIX directory', async () => {
    const {post,dir}=setup();
    const selected=dir('Unicode 项目 é ');
    const response=await post(selected,'Literal space','Memo');
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({disposition:'created',requestedPath:selected,resolvedPath:selected,project:{repoPath:selected}});
  });

  it('bounds a stalled matching alias, coalesces its verification and never serializes an unrelated new folder behind it', async () => {
    const {repo,post,dir,alias,workspace}=setup();
    const physical=dir('physical'), picked=alias(physical,'offline alias'), fresh=dir('fresh');
    expect((await post(picked,'Indexed project','Memo')).status).toBe(201);
    const resolve=workspace.resolveDirectoryIdentity.bind(workspace);
    const visits:string[]=[];
    vi.spyOn(workspace,'resolveDirectoryIdentity').mockImplementation(async requested=>{
      visits.push(requested);
      return requested===picked?new Promise(()=>{}):resolve(requested);
    });
    const a=post(physical,'Never duplicate A',''), b=post(physical,'Never duplicate B','');
    await vi.waitFor(()=>expect(visits.filter(p=>p===picked)).toHaveLength(1));
    expect((await post(fresh,'Independent create','')).status).toBe(201);
    expect((await Promise.all([a,b])).map(r=>r.status)).toEqual([400,400]);
    expect(visits.filter(p=>p===picked)).toHaveLength(1);
    expect(visits.filter(p=>p===fresh)).toHaveLength(2);
    expect(repo.list().map(p=>p.repoPath).sort()).toEqual([picked,fresh].sort());
  });

  it('keeps distinct projects intact when directory resolution fails', async () => {
    const {repo,post,dir}=setup();
    const physical=dir('valid-dir');
    const first=await post(physical,'Existing','memo');expect(first.status).toBe(201);
    const missing=await post(path.join(physical,'missing'),'Not created','');
    expect(missing.status).toBe(400);expect(repo.list()).toHaveLength(1);
  });
});
