@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
if not defined CHVM_TEST_SLOT exit /b 1
if not defined CHVM_PINNED_HELPERS exit /b 1
if not exist "%CHVM_TEST_SLOT%\held-retirement-includes\transaction.hpp" exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
rem Compile the ordinary unbound PE translation unit; it is never executed here.
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /c /Fo"%CHVM_TEST_SLOT%\m70-unbound-entry.obj" "%~dp0..\..\windows-m70-native\entry.cpp"
if errorlevel 1 exit /b 1
cl.exe /nologo /DCHVM_M70_HELD_RETIREMENT_TEST=1 /std:c++20 /EHsc /W4 /WX /I"%CHVM_PINNED_HELPERS%" /I"%CHVM_TEST_SLOT%\held-retirement-includes" /Fo"%CHVM_TEST_SLOT%\held-retirement.obj" /Fe"%CHVM_TEST_SLOT%\chvm-standard-home.exe" "%~dp0probe.cpp" advapi32.lib bcrypt.lib netapi32.lib userenv.lib shell32.lib ole32.lib uuid.lib
exit /b %errorlevel%
