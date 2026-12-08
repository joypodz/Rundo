import {createElement as h} from 'react';
import './workspace-theme.css';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {InboxView,type InboxSection} from './web-inbox-view.ts';
import {ScheduleFormView,type ScheduleFormProps} from './web-schedule-form-view.ts';
import {ScheduleListView,type ScheduleListProps} from './web-schedule-list-view.ts';
import {ObserveProposalView,type ObserveProposalProps} from './web-observe-proposal-view.ts';
import {ScheduleSnapshotView,type ScheduleSnapshotProps} from './web-schedule-snapshot-view.ts';
import {ThreadReceiptView,type ThreadReceiptProps} from './web-thread-receipt-view.ts';
import {PairInventoryView,type PairInventoryProps} from './web-pair-inventory-view.ts';
import {CatalogView,type CatalogViewProps} from './web-agent-catalog-view.ts';
import {WorkspaceAliasView,type WorkspaceAliasViewProps} from './web-workspace-alias-view.ts';
import {BudgetPreferenceView,type BudgetPreferenceProps} from './web-budget-preference-view.ts';
import {ActionLimitView,WatchdogView,type ActionLimitViewProps,type WatchdogViewProps} from './web-run-guard-views.ts';
import {DepthPreferenceView,TemplatePreferenceView,type DepthPreferenceProps,type TemplatePreferenceProps} from './web-plan-preference-views.ts';
import {ApprovalPreferenceView,type ApprovalPreferenceProps} from './web-approval-preference-view.ts';
import {ComposerPreferenceView,type ComposerPreferenceProps} from './web-composer-preference-view.ts';
import {TaskTimelineView,type TimelineChunk} from './web-task-timeline-view.ts';
import {PlanStepsView,type PlanStepView,type PlanEdit} from './web-plan-view.ts';
import {ArtifactListView,SettingsNavView,TaskTreeView,TaskApprovalView,type TaskDecision,type ArtifactChoice,type SettingsChoice,type TaskBranch} from './web-workspace-views.ts';

const bridge=Object.freeze({
  mount(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(sections:InboxSection[]){
        flushSync(()=>root.render(h(InboxView,{sections})));
      },
      clear(){
        // Locking must clear identity-scoped data before another token is used.
        flushSync(()=>root.render(null));
      },
    });
  },
  mountScheduleForm(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:ScheduleFormProps){flushSync(()=>root.render(h(ScheduleFormView,view)));}});
  },
  mountScheduleList(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:ScheduleListProps){flushSync(()=>root.render(h(ScheduleListView,view)));}});
  },
  mountObserveProposals(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:ObserveProposalProps){flushSync(()=>root.render(h(ObserveProposalView,view)));}});
  },
  mountScheduleSnapshots(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:ScheduleSnapshotProps){flushSync(()=>root.render(h(ScheduleSnapshotView,view)));}});
  },
  mountThreadReceipts(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:ThreadReceiptProps){flushSync(()=>root.render(h(ThreadReceiptView,view)));}});
  },
  mountPairInventory(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:PairInventoryProps){flushSync(()=>root.render(h(PairInventoryView,view)));}});
  },
  mountCatalog(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:CatalogViewProps){flushSync(()=>root.render(h(CatalogView,view)));}});
  },
  mountWorkspaceAliases(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:WorkspaceAliasViewProps){flushSync(()=>root.render(h(WorkspaceAliasView,view)));}});
  },
  mountBudgetPreference(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:BudgetPreferenceProps){flushSync(()=>root.render(h(BudgetPreferenceView,view)));}});
  },
  mountActionLimit(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:ActionLimitViewProps){flushSync(()=>root.render(h(ActionLimitView,view)));}});
  },
  mountWatchdog(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:WatchdogViewProps){flushSync(()=>root.render(h(WatchdogView,view)));}});
  },
  mountDepthPreference(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:DepthPreferenceProps){flushSync(()=>root.render(h(DepthPreferenceView,view)));}});
  },
  mountTemplatePreference(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:TemplatePreferenceProps){flushSync(()=>root.render(h(TemplatePreferenceView,view)));}});
  },
  mountApprovalPreference(element:Element){
    const root=createRoot(element);
    return Object.freeze({render(view:ApprovalPreferenceProps){flushSync(()=>root.render(h(ApprovalPreferenceView,view)));}});
  },
  mountComposerPreference(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(view:ComposerPreferenceProps){flushSync(()=>root.render(h(ComposerPreferenceView,view)));},
    });
  },
  mountTimeline(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(chunks:ReadonlyArray<TimelineChunk>){flushSync(()=>root.render(h(TaskTimelineView,{chunks})));},
      clear(){flushSync(()=>root.render(null));},
    });
  },
  mountTaskApproval(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(enabled:boolean,decide:(kind:TaskDecision)=>void){
        flushSync(()=>root.render(h(TaskApprovalView,{enabled,decide})));
      },
      clear(){flushSync(()=>root.render(null));},
    });
  },
  mountPlan(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(steps:PlanStepView[],editable:boolean,edit:PlanEdit){
        flushSync(()=>root.render(h(PlanStepsView,{steps,editable,edit})));
      },
      clear(){flushSync(()=>root.render(null));},
    });
  },
  mountTree(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(branches:TaskBranch[],open:(id:string)=>void){
        flushSync(()=>root.render(h(TaskTreeView,{branches,open})));
      },
      clear(){flushSync(()=>root.render(null));},
    });
  },
  mountSettings(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(choices:SettingsChoice[],select:(panel:string)=>void){
        flushSync(()=>root.render(h(SettingsNavView,{choices,select})));
      },
    });
  },
  mountArtifacts(element:Element){
    const root=createRoot(element);
    return Object.freeze({
      render(choices:ArtifactChoice[],take:(id:string,key:string)=>void){
        flushSync(()=>root.render(h(ArtifactListView,{choices,take})));
      },
      clear(){flushSync(()=>root.render(null));},
    });
  },
});
Object.defineProperty(globalThis,'rundoInboxView',{value:bridge,configurable:false,writable:false});
