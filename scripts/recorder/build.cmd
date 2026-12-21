@echo off
call "%REC_VS%\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 exit /b 1
cl /nologo /O2 /MT /EHsc /utf-8 /std:c++20 /DUNICODE /D_UNICODE /DNOMINMAX /LD /I..\hdr-sdk /I..\hdr-sdk\libjxl-0.11.1\lib\include /Fe:..\..\dist\electron\hdr\capture.dll ..\..\scripts\hdr\capture.cpp /link /IMPLIB:capture.lib windowsapp.lib dxgi.lib d3d11.lib user32.lib
if errorlevel 1 exit /b 1
cl /nologo /O2 /MT /EHsc /utf-8 /std:c++20 /DUNICODE /D_UNICODE /DNOMINMAX /Fe:..\..\dist\electron\recorder.exe ..\..\scripts\recorder\main.cpp /link windowsapp.lib mf.lib mfplat.lib mfreadwrite.lib mfuuid.lib dxgi.lib d3d11.lib ole32.lib oleaut32.lib uuid.lib strmiids.lib d2d1.lib dwrite.lib user32.lib shell32.lib winmm.lib dwmapi.lib
