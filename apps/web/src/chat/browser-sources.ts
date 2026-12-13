import {answerRundoLookup,rundoLookup} from './guide.ts';
import {planChatSend} from './send-plan.ts';
import {planWork} from './work-plan.ts';
import {replyMarks} from './reply-marks.ts';
import {mountRecent} from './recent.ts';
import {readComposerPreferences} from './composer-preferences.ts';

// The build captures these strings in Node before bundling. Keep browser
// functions self-contained, with no dependencies on module scope.
export const sendPlanJs=planChatSend.toString();
export const workPlanJs=planWork.toString();
export const replyMarksJs=replyMarks.toString();
export const lookupJs=rundoLookup.toString();
export const localReplyJs=answerRundoLookup.toString();
export const mountRecentJs=mountRecent.toString();
export const readComposerPreferencesJs=readComposerPreferences.toString();
export {acpSelectionReviewJs,mountAcpChooserJs,chatAcpJs} from './acp-chooser.ts';
export {chatExtensionsJs} from './extensions.ts';
