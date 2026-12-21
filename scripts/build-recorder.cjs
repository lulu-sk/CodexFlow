const { existsSync, mkdirSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

// 使用 VS 2022 x64 C++ 和 Windows SDK 10.0.26100，开发机缺工具时保留截图功能。
if (process.platform === "win32") {
  const finder = path.join(process.env["ProgramFiles(x86)"], "Microsoft Visual Studio/Installer/vswhere.exe");
  const options = { windowsHide: true, timeout: 120000 };
  const vs =
    existsSync(finder) &&
    execFileSync(
      finder,
      [
        "-latest",
        "-products",
        "*",
        "-requires",
        "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
        "-property",
        "installationPath",
        "-utf8",
      ],
      options,
    )
      .toString()
      .trim();
  if (!vs) console.warn("缺少 Visual Studio C++ x64 工具，跳过录屏助手");
  else {
    const cwd = path.resolve(__dirname, "../.tmp/recorder");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(path.resolve(__dirname, "../dist/electron"), { recursive: true });
    require("./hdr/dependencies.cjs").prepare();
    execFileSync(process.env.ComSpec, ["/d", "/c", "..\\..\\scripts\\recorder\\build.cmd"], {
      ...options,
      cwd,
      env: { ...process.env, REC_VS: vs },
      stdio: "inherit",
    });
    execFileSync(path.resolve(__dirname, "../dist/electron/recorder.exe"), ["probe"], options);
  }
}
