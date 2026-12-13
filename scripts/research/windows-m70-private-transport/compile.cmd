@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
if not defined CHVM_TEST_SLOT exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /I"%CHVM_TEST_SLOT%" /Fo"%CHVM_TEST_SLOT%\m70-native.obj" /Fe"%CHVM_TEST_SLOT%\m70-native.exe" "%CHVM_TEST_SLOT%\helper.cpp" advapi32.lib bcrypt.lib shell32.lib ole32.lib uuid.lib
exit /b %errorlevel%
