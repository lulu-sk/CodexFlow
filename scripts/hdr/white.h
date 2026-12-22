#pragma once
// 以当前活动路径的设备名匹配屏幕，不能把支持 HDR 当作已开启 HDR。
float whiteLevel(const wchar_t *name) {
#ifdef HDR_FIXTURE
  return 2.f;
#endif
  UINT32 count=0, modes=0;
  if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS,&count,&modes)) return -1;
  std::vector<DISPLAYCONFIG_PATH_INFO> paths(count);
  std::vector<DISPLAYCONFIG_MODE_INFO> info(modes);
  if (QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS,&count,paths.data(),&modes,info.data(),nullptr)) return -1;
  bool matched = false;
  for (UINT32 i=0;i<count;i++) {
    auto &src=paths[i].sourceInfo;
    auto &dst=paths[i].targetInfo;
    DISPLAYCONFIG_SOURCE_DEVICE_NAME device{{DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,sizeof(device),src.adapterId,src.id}};
    if (DisplayConfigGetDeviceInfo(&device.header) || (name && _wcsicmp(device.viewGdiDeviceName,name))) continue;
    matched = true;
    DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO_2 state{{DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO_2,sizeof(state),dst.adapterId,dst.id}};
    if (!DisplayConfigGetDeviceInfo(&state.header)) {
      if (state.activeColorMode!=DISPLAYCONFIG_ADVANCED_COLOR_MODE_HDR) continue;
    } else {
      DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO legacy{{DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,sizeof(legacy),dst.adapterId,dst.id}};
      if (DisplayConfigGetDeviceInfo(&legacy.header)) {
        if (name) return -1;
        continue;
      }
      if (!legacy.advancedColorEnabled || legacy.wideColorEnforced) continue;
    }
    if (!name) return 1.f;
    DISPLAYCONFIG_SDR_WHITE_LEVEL white{{DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,sizeof(white),dst.adapterId,dst.id}};
    if (!DisplayConfigGetDeviceInfo(&white.header) && white.SDRWhiteLevel>=1000 && white.SDRWhiteLevel<=10000)
      return white.SDRWhiteLevel/1000.f;
    // 已开启 HDR 但参考白不可读，不能当成真实的 80 尼特。
    return -1.f;
  }
  return name && !matched ? -1.f : 0.f;
}
