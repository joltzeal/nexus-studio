# Raccoon OBS Virtual Camera Bridge (macOS)

轻量级 macOS 进程内 AVFoundation 摄像头桥接库，用于在 ShardBrowser（`ShardX` 内核）中直接使用本机 **OBS Virtual Camera** 视频流，同时在系统 `AVFoundation` 层原生映射为对应指纹的摄像头特征，使 `navigator.mediaDevices.enumerateDevices()` 与 `MediaStreamTrack.label` 完全一致。

- **零开发者证书依赖**：普通 `clang -dynamiclib` 双架构（`arm64` + `x86_64`）构建 + `adhoc` 签名即可运行，无需 Apple Developer 付费账号、System Extension 审批或重启。
- **零抓屏中转进程**：直接复用 OBS 已安装的 `OBS Virtual Camera`，无需开启 `Windowed Projector`、无需 `ScreenCaptureKit` 屏幕录制权限、无需后台写 `.frame` 文件。
- **按浏览器进程独立隔离（Fail-closed）**：通过环境变量按每个 ShardBrowser Profile 进程独立配置；在 `AVCaptureDALDevice` 层自动挂起所有非 `OBS Virtual Camera` 的物理与连续互通相机，绝不泄漏宿主机真实相机，多个 Profile 可同时读取同一路 OBS 流并呈现各自不同的摄像头身份。
- **零网页脚本注入**：不修改页面 `navigator.mediaDevices` 或 `MediaStreamTrack.prototype`，所有设备枚举、`deviceId`/`groupId` 与轨道属性均由 Chromium C++ / Blink 原生生成。

## 目录结构

```text
Sources/obs_camera_bridge.m      Objective-C AVFoundation 设备桥接实现
scripts/verify_shardx_obs.py     本机 ShardX + OBS Virtual Camera 多指纹并发验证脚本
Makefile                         独立编译与端到端实测入口
```

> 说明：Raccoon 桌面端在 macOS 构建时由 `apps/desktop/src-tauri/build.rs` 独立编译 `apps/desktop/src-tauri/macos/obs_camera_bridge.m` 并内嵌产物，运行时自动释放到 `<shardbrowser_root>/obs-camera-bridge/`，不依赖本目录。

## 环境变量契约

| 变量名                        | 说明                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `DYLD_INSERT_LIBRARIES`       | 指向 `libraccoon_obs_camera_bridge.dylib` 的绝对路径                                                                                    |
| `RACCOON_OBS_CAMERA_NAME`     | 必填；未设置或为空时桥接库不激活。映射后的 `localizedName`（需与启动 `fingerprint.json` 的 `media_devices.video_input_labels[0]` 一致） |
| `RACCOON_OBS_CAMERA_MODEL`    | 可选；映射后的 `modelID`，默认与 `RACCOON_OBS_CAMERA_NAME` 相同                                                                         |
| `RACCOON_OBS_CAMERA_POSITION` | 可选；`front` 或 `back`，用于移动端指纹对齐前后置方向                                                                                   |
| `RACCOON_OBS_SOURCE_MATCH`    | 可选；匹配宿主虚拟源的名称子串，默认 `OBS Virtual Camera`                                                                               |

## 本地构建与验证

前置条件：本机已安装 OBS（已启用 `OBS Virtual Camera` 系统扩展）及 Raccoon 的 ShardBrowser 内核。

```sh
cd extensions/raccoon-virtual-camera
make bridge
make verify
```
