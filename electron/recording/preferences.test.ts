import { expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { defaultRecording, panelPreferences, preserveHdr, recordingPreferences } from "./preferences";
import { recordingStorage, recordingWindows } from "./storage";
import { DEFAULT_CAPTURE, mergeCapture, normalizeCapture } from "../captureSettings";

it("迁移旧目录与浮条后不再使用旧值，非法值不启用录音", () => {
  const migrated = recordingPreferences(undefined, name => name === "recording-folder.txt" ? "D:/Videos" : "hide");
  expect(migrated).toEqual({ ...defaultRecording, folder: "D:/Videos", toolbar: "hide" });
  expect(recordingPreferences(defaultRecording, () => "hide")).toEqual(defaultRecording);
  expect(recordingPreferences({ fps: 75, delay: 8, folder: "../", microphone: "false", output: "auto", toolbar: "invalid" } as never)).toEqual(defaultRecording);
  expect(normalizeCapture().shortcuts).toMatchObject({record: null, pause: "Ctrl+Alt+F9", stop: "Ctrl+Alt+F10"});
  expect(normalizeCapture({shortcuts: {insert:null, pin:null, feedback:null, pause:null, stop:"F7"}}).shortcuts).toMatchObject({pause:null,stop:"F7"});
});

it("旧截图键优先，非法录屏键不注册，停止键清空或冲突时换成空闲的默认键", () => {
  const shortcuts = { insert:"Ctrl+Alt+F9", pin:"Ctrl+2", feedback:null, record:"Ctrl+F99", stop:"Alt+Alt+X" };
  expect(normalizeCapture({ shortcuts }).shortcuts).toMatchObject({ pin:"Ctrl+2", record:null, pause:null, stop:"Ctrl+Alt+F10" });
  expect(normalizeCapture({ shortcuts:{ ...shortcuts, record:"Alt+F4", stop:null } }).shortcuts).toMatchObject({record:null,stop:"Ctrl+Alt+F10"});
  expect(normalizeCapture({ shortcuts:{ insert:"Ctrl+Alt+F10", pin:"Ctrl+Alt+F11", feedback:null } }).shortcuts).toMatchObject({insert:"Ctrl+Alt+F10",stop:"Ctrl+Alt+F12"});
});

it("保存设置只覆盖草稿中修改过的录屏字段", () => {
  const latest = mergeCapture(DEFAULT_CAPTURE, { recording: { system:true, delay:3 } });
  const draft = mergeCapture(mergeCapture({}, { recording: { fps:30 } }), { shortcuts: { pin:"F9" } });
  const saved = mergeCapture(latest, draft);
  expect(saved.recording).toEqual({ ...defaultRecording, system:true, delay:3, fps:30 });
  expect(saved.shortcuts).toMatchObject({ pin:"F9", stop:"Ctrl+Alt+F10" });
});

it("面板可保存系统声音、帧率、提示和倒计时，指定应用与临时开麦不会写回", () => {
  expect(panelPreferences({ fps: 30, delay: 5, gains:[100,-1,100], mic:"temporary", clicks:true })).toEqual({ fps:30, delay:5, system:true, clicks:true });
  expect(panelPreferences({ pid: 1, birth:"sample", gains:[-1,100,100] })).toEqual({});
  const initial = { ...defaultRecording, microphone:true };
  expect(recordingPreferences({ ...initial, ...panelPreferences({ gains:[-1,-1,-1] }) }).microphone).toBe(true);
});

it("同一个保留 HDR 偏好在普通屏回退，换回 HDR 屏继续保留", () => {
  expect(preserveHdr("hdr",0)).toBe(false);
  expect(preserveHdr("hdr",2)).toBe(true);
  expect(preserveHdr("share",2)).toBe(false);
});

it("清理只删除本实例已确认的剪辑资料，跳过恢复、录制、未登记、链接和变更文件", async () => {
  const folder = mkdtempSync(join(tmpdir(), "record-storage-"));
  const refs = join(folder, "recording-projects"), registry = join(folder,"recording-pending");
  try {
    mkdirSync(refs); mkdirSync(registry);
    const ids = Array.from({ length: 6 }, () => randomUUID());
    const dirs = ids.map((id,i) => {
      const dir = join(folder,".CodexFlow",id);
      mkdirSync(dir,{recursive:true});
      writeFileSync(join(dir,"edit.json"),"{}");
      writeFileSync(join(dir,"tracks.mp4"),"sound");
      const stat = lstatSync(join(dir,"tracks.mp4"),{bigint:true});
      const stemId = [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(":");
      if (i !== 4) writeFileSync(join(refs,id),JSON.stringify({ folder, hash:"sample", stemId }));
      return dir;
    });
    const video = join(folder,"CodexFlow-"+ids[0]+".mp4");
    writeFileSync(video,"video");
    writeFileSync(join(dirs[0],"part.mp4"),"source");
    writeFileSync(join(dirs[1],"pending"),"1");
    writeFileSync(join(dirs[2],"active"),"");
    writeFileSync(join(registry,ids[3]),folder);
    writeFileSync(join(dirs[5],"tracks.mp4"),"replaced");
    const linked = randomUUID(), target = join(folder,"other");
    mkdirSync(target);
    writeFileSync(join(target,"edit.json"),"keep");
    symlinkSync(target,join(folder,".CodexFlow",linked),"junction");
    writeFileSync(join(refs,linked),JSON.stringify({folder,hash:"other"}));
    // 损坏的登记只跳过自身。
    const broken = randomUUID();
    mkdirSync(join(folder,".CodexFlow",broken));
    writeFileSync(join(folder,".CodexFlow",broken,"edit.json"),"keep");
    writeFileSync(join(refs,broken),"{");
    const alias = (process.platform === "win32" ? folder.toUpperCase() : folder) + "/";
    const before = await recordingStorage(folder,alias);
    expect(before).toMatchObject({ videos:5, edits:9, recovery:7 });
    writeFileSync(join(dirs[0],"edit.json"),"changed");
    await expect(recordingStorage(folder,alias,before.revision)).rejects.toThrow();
    const { revision } = await recordingStorage(folder,folder);
    recordingWindows.add("busy");
    await expect(recordingStorage(folder,folder,revision)).rejects.toThrow();
    recordingWindows.delete("busy");
    await recordingStorage(folder,folder,revision);
    expect(readFileSync(join(folder,".CodexFlow",broken,"edit.json"),"utf8")).toBe("keep");
    expect(existsSync(join(refs,ids[0]))).toBe(false);
    expect(readFileSync(join(target,"edit.json"),"utf8")).toBe("keep");
    expect(readFileSync(video,"utf8")).toBe("video");
    expect(readFileSync(join(dirs[0],"part.mp4"),"utf8")).toBe("source");
    expect(existsSync(join(dirs[0],"edit.json"))).toBe(false);
    expect(existsSync(join(dirs[0],"tracks.mp4"))).toBe(false);
    for (const dir of dirs.slice(1,5)) expect(readFileSync(join(dir,"edit.json"),"utf8")).toBe("{}");
    expect(readFileSync(join(dirs[5],"tracks.mp4"),"utf8")).toBe("replaced");
  } finally {
    recordingWindows.delete("busy");
    rmSync(folder,{recursive:true,force:true});
  }
});
