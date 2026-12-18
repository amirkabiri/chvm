@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
if not defined CHVM_TEST_SLOT exit /b 1
if not defined CHVM_PINNED_HELPERS exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /I"%CHVM_PINNED_HELPERS%" /Fo"%CHVM_TEST_SLOT%\home-fixture.obj" /Fe"%CHVM_TEST_SLOT%\chvm-standard-home.exe" "%~dp0probe.cpp" advapi32.lib bcrypt.lib netapi32.lib userenv.lib shell32.lib ole32.lib uuid.lib
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /guard:cf /Fo"%CHVM_TEST_SLOT%\m70-standalone.obj" /Fe"%CHVM_TEST_SLOT%\chvm-m70-standalone.exe" "%~dp0..\..\windows-m70-native\entry.cpp" advapi32.lib bcrypt.lib userenv.lib shell32.lib ole32.lib uuid.lib /link /GUARD:CF /DYNAMICBASE /NXCOMPAT /DEPENDENTLOADFLAG:0x800 /MANIFESTUAC:"level='asInvoker' uiAccess='false'"
if errorlevel 1 exit /b 1
cl.exe /nologo /DCHVM_M70_REMOVAL_FIXTURE=1 /std:c++20 /EHsc /W4 /WX /MT /guard:cf /Fo"%CHVM_TEST_SLOT%\m70-removal-fixture.obj" /Fe"%CHVM_TEST_SLOT%\chvm-m70-removal-fixture.exe" "%~dp0..\..\windows-m70-native\entry.cpp" advapi32.lib bcrypt.lib userenv.lib shell32.lib ole32.lib uuid.lib /link /GUARD:CF /DYNAMICBASE /NXCOMPAT /DEPENDENTLOADFLAG:0x800 /MANIFESTUAC:"level='asInvoker' uiAccess='false'"
exit /b %errorlevel%
