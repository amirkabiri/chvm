@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++17 /EHsc /W4 /WX /Fo"%RUNNER_TEMP%\chvm-dacl.obj" /Fe"%RUNNER_TEMP%\chvm-dacl.exe" "%~dp0probe.cpp" advapi32.lib shell32.lib ole32.lib uuid.lib
exit /b %errorlevel%
