/** 两家服务共用的语言，界面名称由系统按当前界面语言生成。 */
export const languages = [
  "zh-Hans","zh-Hant","en","ja","ko","fr","de","es","pt","it","ru","ar","hi","th","vi","id","ms","tr",
  "nl","pl","uk","cs","sv","da","fi","nb","el","ro","hu","he","fa","bn","ur","ta","te","fil","km","lo",
  "my","bg","hr","sk","sl","et","lv","lt","ca","sw",
] as const;
export type Language = typeof languages[number];
export type Provider = "microsoft" | "google";
export type TranslationRequest = {text:string; to:string; from?:string; provider?:Provider};
export type TranslationResult = {text:string; detected?:Language};

/** 复制和翻译共用中日文断词规则，避免在假名、汉字和相邻标点间补空格。 */
export function joinsWithoutSpace(left: string, right: string) {
  return /^[，。！？：；、）》」』】,.!?:;)]/.test(right) || /[（《「『【(]$/.test(left) ||
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー，。！？：；、）》」』】]$/u.test(left) &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー（《「『【]/u.test(right);
}

/** 进程边界只接受完整的白名单值。 */
export function isLanguage(value:unknown): value is Language {
  return typeof value === "string" && (languages as readonly string[]).includes(value);
}

/** 统一操作系统和服务返回的地区、简繁及旧语言代码。 */
export function languageOf(locale?:string): Language | undefined {
  if (typeof locale !== "string") return;
  const [code,...tags]=locale.toLowerCase().replace(/_/g,"-").split("-");
  if (code==="zh") return tags.includes("hant") || (!tags.includes("hans") && tags.some(t=>["tw","hk","mo"].includes(t))) ? "zh-Hant" : "zh-Hans";
  if (code==="iw") return "he";
  if (code==="tl") return "fil";
  if (code==="no") return "nb";
  return isLanguage(code) ? code : undefined;
}

/** 跟随电脑首选语言，原文与系统同语时优先用下一门语言。 */
export function systemTarget(locales:string[],from?:string): Language {
  return locales.map(languageOf).find((lang):lang is Language=>!!lang && lang!==from) ?? (from==="en"?"zh-Hans":"en");
}
