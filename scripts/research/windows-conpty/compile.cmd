@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++17 /EHsc /W4 /WX /Fo"%RUNNER_TEMP%\chvm-conpty.obj" /Fe"%RUNNER_TEMP%\chvm-conpty.exe" "%~dp0host.cpp"
exit /b %errorlevel%
