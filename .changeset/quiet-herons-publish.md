---
'@productive/mail': minor
---

Documentation (README) et pipeline de publication (azure-pipelines.yml, azure/setup.yml, azure/pending-changesets.yml). Remplissage du point d'entree public src/index.ts selon la liste de la section 3.5, et correction des exports manquants de MailModule qui empechaient un projet hote d'injecter MailService et MailAdminService.
