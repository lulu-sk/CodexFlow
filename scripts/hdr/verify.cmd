@echo off
setlocal
cd /d "%~dp0\..\.."
if not exist dist\electron\desktop-capture.exe exit /b 2
for /f "usebackq tokens=*" %%v in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "REC_VS=%%v"
call "%REC_VS%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
set "CFLAGS=/nologo /O2 /MT /EHsc /utf-8 /std:c++20 /DUNICODE /D_UNICODE /DNOMINMAX /I.tmp\hdr-sdk /I.tmp\hdr-sdk\libjxl-0.11.1\lib\include"
set "LIBS=windowsapp.lib dxgi.lib d3d11.lib user32.lib"
xcopy /I /Y dist\electron\hdr .tmp\hdr >nul || exit /b 1
xcopy /I /Y dist\electron\hdr .tmp\hdr-test\hdr >nul || exit /b 1
copy /Y dist\electron\desktop-capture.exe .tmp\hdr-test\ >nul || exit /b 1
cl %CFLAGS% /Fo.tmp\verify.obj /Fe:.tmp\verify.exe scripts\hdr\verify.cpp /link %LIBS% || exit /b 1
cl %CFLAGS% /LD /DHDR_FIXTURE /Fo.tmp\hdr-test\capture.obj /Fe:.tmp\hdr-test\hdr\capture.dll scripts\hdr\capture.cpp /link %LIBS% /IMPLIB:.tmp\hdr-test\capture.lib || exit /b 1
.tmp\verify.exe || exit /b 1
.tmp\hdr-test\desktop-capture.exe hdr || exit /b 1
