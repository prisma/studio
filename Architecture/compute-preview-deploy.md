# Compute Preview Deploys

This document is normative for the hosted demo and branch-scoped Prisma Composer deployments.

## Purpose and Application

Studio needs a stable hosted demo and isolated branch previews without managing
Compute resources by hand. `module.ts` declares the `studio` app root (`appRoot()`)
with one `demo` service from `demo/ppg-dev/compute-service.ts`; its address, and its
name on the platform, is `studio.demo`. This is demo infrastructure;
Composer MUST stay in dev dependencies and MUST NOT enter the published library API.

Composer publishes the app root and the service to the branch's application topology under their addresses, which are distinct because every address below the root starts with the app name. The root MUST remain `studio` to target the connected project, and the service MUST be `demo`.

The service MUST use Composer's directory build adapter with
`dependencies: "bundled"` to include the complete `deploy/` artifact, with
`bundle/server.bundle.js` as its entry. Each environment MUST start with its own
ephemeral, seeded database. Hosted deployments MUST disable Streams and its
WAL sidecar. `compute-runtime.ts` MUST use Prisma Dev's stateless database
lifecycle directly, since the public starter always launches Streams and writes
its state into the application's read-only home. Query execution MUST remain
direct TCP. Source-mode `pnpm demo:ppg` continues to run the complete Streams demo.

`prisma.config.ts` MUST name `./module.ts` as the `entry` and register `prismaCloud()`,
`nodeBuild()`, and `prismaState()` in its `deploy` section. Hosted state lets a fresh CI checkout converge the same
environment without custom resource state. The configured `ap-southeast-1` region
is used only when creating a project; an existing project keeps its region.
The `prisma` CLI and the Composer packages MUST be pinned to exact versions in dev
dependencies, and moved together: `prisma` MUST be the release whose dependencies
name the same Composer version, or `prisma deploy` stops with `CLI.SECOND_PACKAGE_COPY`.
Composer runs Alchemy in process from its own dependency, so Studio does not list
`alchemy` or `effect`.

## Running the Server as Another App's Service

`build-compute.ts` takes `--runtime-module <file>`: a module that exports `appPort` and `startRuntime`. Another Composer app passes its own module to run this server as one of its services, with that service's port and data sources, instead of the hosted demo's `compute-service.ts` and `compute-runtime.ts`. Without the flag the build is the hosted demo's, unchanged.

The bundled server calls `startDemoTemporalRuntime()` like the source demo does. A bundle holds no local Temporal binary, so it connects to Temporal only when its runtime set `STUDIO_TEMPORAL_ADDRESS` before returning; the hosted demo sets none and shows no Temporal views.

## Git Connection and Credentials

The `prisma/studio` repository MUST be connected to the intended Prisma project
through the Prisma GitHub App. The Composer app name MUST match that project's
name. A local CLI project link is stored in gitignored `.prisma/local.json` and
MUST NOT be committed or relied upon by CI.

The workflow MUST authenticate through GitHub OIDC with `id-token: write`.
The official deploy action exchanges the job's identity for a short-lived workspace
token and selects its workspace. Studio MUST NOT configure a long-lived Prisma
service token or workspace-ID variable in the workflow.

The Console framework importer is not required for this library repository.
Creating an empty `studio` project and running `prisma project link studio` followed
by `prisma git connect https://github.com/prisma/studio` connects it to the Composer
app and workflow already in the repository. No generic root `start` script or
automatically scaffolded deployment workflow is required.

The CLI connection MUST be used for this setup. Console's Connect GitHub button
also runs the framework importer and can reject the library repository before
connecting it. CLI authentication MUST target the workspace containing the empty
project; the browser's current workspace does not change an existing CLI session.

## Branch Identity and Triggering

- Deploys MUST run on branch pushes and MAY be rerun manually. Opening a PR alone
  does not trigger a deployment. Fork repositories MUST skip the deployment job.
- Deploys MUST check out the triggering commit. The official action MUST select
  production for the default branch and an isolated environment for other branches.
  Studio MUST NOT override the environment with a PR merge ref or force `main` into one.
- Environment names MUST retain the exact Git ref, including slashes and case. Composer
  validates Git refs; Studio MUST NOT slug or truncate them. Distinct branches
  such as `feature/foo` and `feature-foo` must stay distinct.
- The service name MUST remain `demo` inside every environment. Composer manages
  the project, branch, service, versions, runtime configuration, and hosted state.
- Deployments for one branch MUST share a concurrency group and MUST NOT cancel
  an in-progress Composer operation, which owns a hosted state lease.

## Build and Deploy

The workflow MUST use the pinned official `prisma/cloud-deploy-action` with
`install-command: pnpm install --frozen-lockfile` and `module: module.ts`.
The pinned action MUST read the run report of the Composer version Studio pins:
Composer 0.45 writes version 3, which the action reads from v1.13.1.
Its build command MUST run `pnpm build:deploy` followed by the Composer assembly
regression test and the assembled database bundle boot test on Linux,
before deployment. The action runs the installed Prisma CLI under Bun.
The boot test MUST reproduce Linux's read-only application data directory,
verify seeded rows through the BFF, and require Streams to be absent from config.

Composer MUST copy the self-contained build without a runtime dependency trace.
Tracing Prisma Dev's operating-system and temp-file reads would incorrectly stage
build-machine files and fail Linux assembly. Generated Composer and Alchemy
directories MUST be gitignored and excluded from lint/typecheck.

The bundled server MUST read its HTTP port from `service.port()` through the
prebuilt-assets module and bind `0.0.0.0`. The app root MUST bind the service's reserved
port parameter to `8080`, which Composer also uses for Compute's HTTP mapping.
The bundled server MUST rely on its actual `Bun.serve` bind to detect port
conflicts. A successful TCP connection probe does not establish whether this
process can bind its listener. The source demo's
local port diagnostic remains enabled and continues to use
`STUDIO_DEMO_PORT` (default `4310`). There is no fixed-port Compute wrapper.

The workflow MUST fail when the deploy action skips for missing credentials rather
than silently reporting success. A skipped action MUST NOT post a success comment.
After deployment, the workflow MUST verify the public `/api/config` endpoint with
up to three minutes of startup retries and require a boot identifier, an enabled
database, a seeded timestamp, and no Streams configuration. A failed startup
MUST fail the job before posting a preview
comment; successful artifact upload alone is insufficient. An absent URL MUST
fail explicitly before making a request.

## Teardown and PR Feedback

The repository connection owns branch deletion: Prisma removes the matching
preview's services, databases, and buckets. Production and the default branch are
protected. Studio MUST NOT maintain a custom destroy job or resource-enumeration
helper. The connection's cleanup does not depend on a workflow firing on deletion.

Successful non-default branch deploys MUST update one sticky PR comment on each
already-open PR for that same repository branch, using the action's `url` output.
The existing `<!-- studio-compute-preview -->` marker MUST be retained, and the
comment MUST show the exact environment name and the `studio.demo` service. Only comments owned
by `github-actions[bot]` may be edited. A branch without an open PR still deploys;
its URL remains available in the action's workflow summary.

## Migration

Renaming the Composer service from `studio` to `demo` creates a new Compute service
and public URL in each environment on its next deploy. Composer removes the old
managed service through its normal convergence. The project remains `studio`;
links to the former service URL must use the new deployment URL instead.

Existing hand-created services are not Composer-managed state. The migration
MUST NOT try to adopt, delete, or add compatibility paths for them. New Composer
environments can be provisioned alongside them; older services require explicit
cleanup in Prisma Console. If a target branch already contains resources but has
no Composer state, Composer refuses to overwrite it. Use a fresh empty project or
clear the obsolete environment explicitly before deploying.

Before merging, connect the intended project, rerun the branch workflow, and verify
the preview URL. The merge push then deploys the stable demo on the default branch.

Upgrading Composer is one-way for each environment. Since 0.35, Composer names every platform resource by its full address (`studio.demo`), and since 0.45 it stores the variables it sets on each service. An older Composer that deploys an upgraded environment afterwards stops, or looks for the old names and recreates the resources. So an environment MUST NOT be redeployed from a commit that pins an older Composer: do not rerun an old workflow run, and do not revert a Composer upgrade on `main`; fix forward instead.

Studio moved from Composer 0.28 straight to 0.45. Composer's guide asks an environment last deployed before 0.35 to deploy once with 0.35 to 0.39 first, because otherwise a service can receive another service's old variable until its next deployment. Studio's app has one service with no dependencies and no databases or buckets, so there is no other service's variable to receive. The direct upgrade was tested on a preview environment that Composer 0.28 had deployed first: the service was updated in place, kept its URL, passed the `/api/config` check, and the 0.28 variables (`COMPOSER_DEMO_ORIGIN`, `COMPOSER_DEMO_PORT`) were deleted. The hosted demo keeps no data, so if an environment's upgrade still fails, removing it and deploying again loses nothing. Call Composer's `destroy` operation from `@prisma/composer/control` with the pinned Composer, as Composer's deploy guide shows under "Removing an app or an environment", then rerun the branch's workflow once it returns `ok`. It removes the environment's resources and its Platform branch but keeps the Git branch, so an open pull request stays open; deleting the Git branch would close it. The environment then gets a new generated URL, as Composer's deploy guide says of recreated apps: take the new URL from the rerun workflow's output, and update every link to the old one. The call needs `environment` (the Git branch name, or `'production'` for `main`), `config: { value, file }`, where `value` is the `deploy` section of `prisma.config.ts` and `file` is that file's path, `PRISMA_SERVICE_TOKEN` and `PRISMA_WORKSPACE_ID` in the environment (it does not use a `prisma auth login` session), and a finished `pnpm build:deploy`, because it assembles the app as a deploy does. For production, when nothing else in the project holds an app, a database or a bucket (a preview environment, or a service made by hand), it also deletes the `studio` project, which then has to be created and connected again as described under Git Connection and Credentials. Do not delete production's resources by hand in Prisma Console, because Composer's hosted deploy state would still list them.
