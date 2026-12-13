@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
if not defined CHVM_TEST_SLOT exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /Fo"%CHVM_TEST_SLOT%\node-fixture.obj" /Fe"%CHVM_TEST_SLOT%\chvm-standard-node.exe" "%~dp0node-fixture.cpp" advapi32.lib bcrypt.lib netapi32.lib
exit /b %errorlevel%
