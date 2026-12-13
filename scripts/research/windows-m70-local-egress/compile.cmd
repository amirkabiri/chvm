@echo off
setlocal
if not defined CHVM_WFP_VCVARS exit /b 1
if not defined CHVM_WFP_SLOT exit /b 1
call "%CHVM_WFP_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /Fo"%CHVM_WFP_SLOT%\canary.obj" /Fe"%CHVM_WFP_SLOT%\wfp-local-canary.exe" "%~dp0canary.cpp" fwpuclnt.lib ws2_32.lib rpcrt4.lib ole32.lib
exit /b %errorlevel%
