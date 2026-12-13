@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
if not defined CHVM_TEST_SLOT exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++17 /EHsc /W4 /WX /Fo"%CHVM_TEST_SLOT%\chvm-native-history.obj" /Fe"%CHVM_TEST_SLOT%\chvm-native-history.exe" "%~dp0probe.cpp" advapi32.lib bcrypt.lib shell32.lib ole32.lib uuid.lib
exit /b %errorlevel%
