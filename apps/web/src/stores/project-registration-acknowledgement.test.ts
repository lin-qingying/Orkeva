import { afterEach, describe, expect, it } from 'vitest';
import { readProjectRegistrationAcknowledgement, readRegistrationProject } from './project-registration-acknowledgement';
import { useProjectStore } from './projectStore';
const requested = { repoPath: 'C:\\Synthetic\\Alias', name: ' Requested ', description: ' Memo ' };
const project = { id: 'created', repoPath: requested.repoPath, name: 'Requested', description: 'Memo', instructions: '',
  pinnedFiles: [], defaultModel: '', detectedDocs: [], createdAt: 1, updatedAt: 1 };
const receipt = { disposition: 'created', requestedPath: requested.repoPath, resolvedPath: requested.repoPath,
  project };

describe('project registration receipt', () => {
  it('accepts a new receipt with server-selected visible path', () => {
    expect(readProjectRegistrationAcknowledgement(receipt, requested)).toEqual(receipt);
  });
  it('keeps an explicit existing registration separate even if submitted metadata disagrees', () => {
    const old = {...receipt, disposition:'existing', project:{...project,id:'old',repoPath:'c:\\Synthetic\\Actual',name:'Existing',description:'Original'}};
    expect(readProjectRegistrationAcknowledgement(old, requested)).toEqual(old);
  });
  it.each([
    {project}, {ok:true}, {...receipt,requestedPath:'wrong'},
    {...receipt,project:{...project,name:'Wrong'}},
    {...receipt,project:{...project,description:'Wrong'}},
    {...receipt,project:{...project,repoPath:'Wrong'}},
    {...receipt,project:{...project,description:undefined}},
    {...receipt,project:{...project,id:''}},
    {...receipt,project:{...project,updatedAt:0}},
  ])('does not accept incomplete, unrelated or discrepant success %#', response => {
    expect(readProjectRegistrationAcknowledgement(response,requested)).toBeNull();
  });
  it('rejects default-constructed or partial records on explicit reuse as well',()=>{
    expect(readRegistrationProject({...project,detectedDocs:undefined})).toBeNull();
    expect(readRegistrationProject(project)).toEqual(project);
  });
});

describe('registration state ownership', () => {
  const initial = useProjectStore.getState().projects;
  afterEach(() => useProjectStore.setState({ projects: initial }));
  it('never resurrects a locally removed record or replaces a different incarnation', () => {
    useProjectStore.setState({projects: []});
    expect(useProjectStore.getState().acceptRegisteredProject(project, project)).toBeNull();
    expect(useProjectStore.getState().projects).toEqual([]);
    const replacement={...project,createdAt:2,updatedAt:2};
    useProjectStore.setState({projects:[replacement]});
    expect(useProjectStore.getState().acceptRegisteredProject(project, project)).toBeNull();
    expect(useProjectStore.getState().projects[0]).toBe(replacement);
  });
  it('accepts exact fresh server data but does not replace a newer same-tick local record', () => {
    useProjectStore.setState({projects:[project]});
    const changed={...project,name:'Fresh verified name'};
    expect(useProjectStore.getState().acceptRegisteredProject(changed,project)).toBe(changed);
    const later={...changed,name:'Later local update'};
    useProjectStore.setState({projects:[later]});
    expect(useProjectStore.getState().acceptRegisteredProject(changed,project)).toBe(later);
    expect(useProjectStore.getState().projects[0]).toBe(later);
  });
});
