@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
if not defined CHVM_TEST_SLOT exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++17 /EHsc /W4 /WX /MT /O2 /Fo"%CHVM_TEST_SLOT%\native-history.obj" /Fe"%CHVM_TEST_SLOT%\history-win-x64.exe" "%~dp0helper.cpp" advapi32.lib bcrypt.lib shell32.lib ole32.lib uuid.lib /link /Brepro
exit /b %errorlevel%
