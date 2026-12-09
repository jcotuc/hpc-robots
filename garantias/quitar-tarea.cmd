@echo off
rem Borra la tarea "HPC Garantias" (el robot vuelve a ser solo manual con correr.cmd).
schtasks /Delete /TN "HPC Garantias" /F
pause
