import { formatDate, formatDateTime } from "../../lib/utils";

export const WORDS = {
  title: ["Under maintenance", "系统维护中"],
  text: ["We are upgrading the system. Please wait, it will open by itself.", "我们正在升级系统，请稍等，完成后会自动打开。"],
  late: ["It is taking a little longer than expected.", "比预计的时间久一点，请再等等。"],
  typed: ["What you typed is still here. Please do not close this page.", "你打的内容还在，请不要关闭这个页面。"],
  clockIn: ["Please tell HR your time.", "请把时间告诉 HR。"],
  reopened: ["The system is open again. Please save your work.", "系统已重新开放，请保存你的内容。"],
  testing: ["Testing during maintenance. Changes are real.", "维护测试中，改动是真实的。"],
  wrongCode: ["This code does not work for this maintenance.", "这个测试码不能用。"],
  noAnswer: ["No answer. Please try again.", "没有回应，请再试一次。"],
} as const;

export const TESTER_LABEL = "Tester code 测试码";

/** 24-hour Malaysian time; the date too when it is another day. */
export function clockTime(at: number, now: number): string {
  const [day, time] = formatDateTime(new Date(at).toISOString()).split(" ");
  return day === formatDate(new Date(now).toISOString()) ? time : `${day} ${time}`;
}

export const closesAt = (time: string) => [`This system closes for maintenance at ${time}. Please save your work now.`, `系统将在 ${time} 开始维护，请现在先保存。`];
export const reopensAround = (time: string) => [`Expected to reopen around ${time}.`, `预计 ${time} 左右重新开放。`];
