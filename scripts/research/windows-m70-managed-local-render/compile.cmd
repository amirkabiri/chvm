@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
if not defined CHVM_TEST_SLOT exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
if "%1"=="browser" goto browser
if "%1"=="guardian" goto guardian
exit /b 1
:browser
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /DCHVM_M70_BROWSER /I"%CHVM_TEST_SLOT%" /Fo"%CHVM_TEST_SLOT%\m70-native.obj" /Fe"%CHVM_TEST_SLOT%\m70-native.exe" "%CHVM_TEST_SLOT%\managed.cpp" advapi32.lib bcrypt.lib shell32.lib ole32.lib uuid.lib fwpuclnt.lib rpcrt4.lib ws2_32.lib
exit /b %errorlevel%
:guardian
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /I"%CHVM_TEST_SLOT%" /Fo"%CHVM_TEST_SLOT%\m70-guardian.obj" /Fe"%CHVM_TEST_SLOT%\m70-guardian.exe" "%CHVM_TEST_SLOT%\managed.cpp" advapi32.lib bcrypt.lib shell32.lib ole32.lib uuid.lib fwpuclnt.lib rpcrt4.lib ws2_32.lib
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /Fo"%CHVM_TEST_SLOT%\wfp-local-canary.obj" /Fe"%CHVM_TEST_SLOT%\wfp-local-canary.exe" "%CHVM_TEST_SLOT%\lease.cpp" fwpuclnt.lib ws2_32.lib rpcrt4.lib ole32.lib
exit /b %errorlevel%
