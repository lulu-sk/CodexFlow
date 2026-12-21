// 只在 Windows 构建时获取固定版本，截图期间不联网。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const cache = path.resolve(__dirname, "../../.tmp/hdr-sdk");
const output = path.resolve(__dirname, "../../dist/electron/hdr");
const dlls = ["uhdr", "avif", "jxl", "jxl_cms", "brotlienc", "brotlidec", "brotlicommon"].map(name => name + ".dll");
const headers = [
  ["libavif-1.3.0", "AOMediaCodec/libavif", "0a545e953cc049bf5bcf4ee467306a2f113a75110edf59e61248873101cd26c1", "include/avif/avif.h"],
  ["libultrahdr-1.4.0", "google/libultrahdr", "e7e1252e2c44d8ed6b99ee0f67a3caf2d8a61c43834b13b1c3cd485574c03ab9", "ultrahdr_api.h"],
  ["libjxl-0.11.1", "libjxl/libjxl", "1492dfef8dd6c3036446ac3b340005d92ab92f7d48ee3271b5dac1d36945d3d9", "lib/include/jxl", "PATENTS"],
  ["brotli-1.1.0", "google/brotli", "e720a6ca29428b803f4ad165371771f5398faba397edf6778837a18599ea13ff"],
];
/** 校验下载和本地缓存后才解包，仅提取必要文件。 */
function unpack(name, url, digest, args) {
  const file = path.join(cache, name);
  const options = { cwd: cache, windowsHide: true, timeout: 120000, stdio: "inherit" };
  const valid = () => fs.existsSync(file) && createHash("sha256").update(fs.readFileSync(file)).digest("hex") === digest;
  if (!valid()) {
    execFileSync("curl.exe", ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--retry", "2", "--max-time", "90", "-o", file, url], options);
    if (!valid()) throw Error("HDR dependency checksum: " + name);
  }
  execFileSync("tar.exe", ["-xf", file, ...args], options);
}
/** 与 Starward.Codec 包标明的原生接口版本对齐，保留许可和专利声明。 */
function prepare() {
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(output, { recursive: true });
  unpack("Starward.Codec.0.5.2.nupkg", "https://api.nuget.org/v3-flatcontainer/starward.codec/0.5.2/starward.codec.0.5.2.nupkg",
    "026ade4b033aa330ea28c43783a9d9d5b54a1205d850c9e9af8bd5006da18465", ["-C", output, "--strip-components", "3", ...dlls.map(name => "runtimes/win-x64/native/" + name)]);
  for (const [name, repo, hash, ...parts] of headers) {
    unpack(name + ".tar.gz", "https://codeload.github.com/" + repo + "/tar.gz/refs/tags/v" + name.split("-").at(-1), hash,
      ["LICENSE", ...parts].map(part => name + "/" + part));
    fs.copyFileSync(path.join(cache, name, "LICENSE"), path.join(output, name + ".txt"));
  }
  const jxl = path.join(cache, "libjxl-0.11.1");
  fs.copyFileSync(path.join(jxl, "PATENTS"), path.join(output, "JXL-PATENTS.txt"));
  fs.writeFileSync(path.join(jxl, "lib/include/jxl/jxl_export.h"), "#define JXL_EXPORT\n");
  fs.writeFileSync(path.join(jxl, "lib/include/jxl/version.h"), "#pragma once\n");
}
module.exports = { prepare, files: ["capture.dll", ...dlls, ...headers.map(([name]) => name + ".txt"), "JXL-PATENTS.txt"] };
