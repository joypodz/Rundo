// Only the host's closed set of timeline and aggregate tool categories is displayed.
export const activityLabelsJs=String.raw`const timelineLabels={
  'task.queued':'任务已接收','task.submitting':'正在启动 Agent','task.running':'Agent 已确认接收',
  'task.cancel_requested':'等待 Agent 确认取消','task.succeeded':'任务成功','task.failed':'任务失败','task.cancelled':'任务已取消',
  'approval.pending':'等待人工审批','approval.approved':'人工审批已通过','approval.rejected':'人工审批已拒绝',
  'approval.expired':'人工审批已过期','approval.withdrawn':'审批已撤回','cancel.requested':'已记录取消请求',
  'output.attached':'终端已开始输出','plan.confirmed':'已确认选中的计划步骤','handoff.queued':'已保存接班任务，尚未启动',
};
const followStates={awaiting_run:'已保存，等待原会话接收首条消息',not_sent:'任务已经停止接收补充，未发送',pending:'等待审批',approved:'已批准',rejected:'已拒绝',expired:'已过期',claimed:'等待确认',inserted:'已加入当前会话',uncertain:'发送结果不确定',limit_reached:'达到本次运行的追加上限，未发送'};
const toolLabels={read:'读取',edit:'编辑',search:'检索',execute:'执行',fetch:'获取资源'};`;
