@echo off
call "%REC_VS%\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 exit /b 1
if "%~1"=="matrix" goto matrix
fxc /nologo /O3 /Qstrip_debug /Qstrip_reflect /T vs_5_0 /E vertex /Fh vertex.h /Vn vertex ..\..\scripts\recorder\shader.hlsl || exit /b 1
for %%s in (tone luma chroma scene) do fxc /nologo /O3 /Qstrip_debug /Qstrip_reflect /T ps_5_0 /E %%s /Fh %%s.h /Vn %%s ..\..\scripts\recorder\shader.hlsl || exit /b 1
cl /nologo /O2 /MT /EHsc /utf-8 /std:c++20 /DUNICODE /D_UNICODE /DNOMINMAX /LD /I..\hdr-sdk /I..\hdr-sdk\libjxl-0.11.1\lib\include /Fe:..\..\dist\electron\hdr\capture.dll ..\..\scripts\hdr\capture.cpp /link /IMPLIB:capture.lib windowsapp.lib dxgi.lib d3d11.lib user32.lib
if errorlevel 1 exit /b 1
cl /nologo /O2 /MT /EHsc /utf-8 /std:c++20 /DUNICODE /D_UNICODE /DNOMINMAX /I. /Fe:..\..\dist\electron\recorder.exe ..\..\scripts\recorder\main.cpp /link windowsapp.lib mf.lib mfplat.lib mfreadwrite.lib mfuuid.lib dxgi.lib d3d11.lib ole32.lib oleaut32.lib uuid.lib strmiids.lib d2d1.lib dwrite.lib user32.lib shell32.lib wmcodecdspuuid.lib winmm.lib dwmapi.lib
exit /b %errorlevel%
:matrix
cl /nologo /O2 /MT /EHsc /utf-8 /std:c++20 /DUNICODE /D_UNICODE /DNOMINMAX /I. /Fe:matrix.exe ..\..\scripts\recorder\matrix.cpp /link windowsapp.lib mf.lib mfplat.lib mfreadwrite.lib mfuuid.lib dxgi.lib d3d11.lib ole32.lib oleaut32.lib uuid.lib strmiids.lib d2d1.lib dwrite.lib user32.lib shell32.lib wmcodecdspuuid.lib winmm.lib dwmapi.lib
if errorlevel 1 exit /b 1
matrix.exe
