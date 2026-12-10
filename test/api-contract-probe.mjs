import { Probe } from "./contract-probe/harness.mjs";
import {
  credentialStage,
  departureStage,
  holdingsStage,
  profileStage,
  secondFactorStage,
} from "./contract-probe/account.mjs";
import {
  consentStage,
  deviceStage,
  impersonationStage,
  registrationStage,
  signOutNoticeStage,
} from "./contract-probe/applications.mjs";
import {
  auditStage,
  consoleDepartureStage,
  contactProofStage,
  credentialsStage,
  elevationStage,
  instanceStage,
  passkeyStage,
} from "./contract-probe/console.mjs";
import { eventDeliveryStage, storageStage, testMessageStage } from "./contract-probe/delivery.mjs";
import {
  accountAccessStage,
  accountCreationStage,
  accountRemovalStage,
  accountSafeguardStage,
  forcedChangeStage,
  mailStage,
} from "./contract-probe/directory.mjs";
import {
  dynamicApplicationStage,
  ownedMiniProgramStage,
  platformStage,
} from "./contract-probe/platforms.mjs";
import { Passkey } from "./contract-probe/passkey.mjs";
import { recoveryStage, signInStage } from "./contract-probe/sign-in.mjs";

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const fixture = JSON.parse(raw);
const probe = new Probe(fixture);
const operator = probe.browser(fixture.administrator);

await elevationStage(probe, operator);
await storageStage(probe, operator);

const person = await signInStage(probe, "+8613900139001");
await recoveryStage(probe, person);
await profileStage(probe, person);
await secondFactorStage(probe, person, probe.browser());
await credentialStage(probe, person, "+8613900139002");

await instanceStage(probe, operator);
await credentialsStage(probe, operator);
const passkey = new Passkey();
await holdingsStage(probe, operator, fixture.own, passkey);
await passkeyStage(probe, operator, passkey);
const managed = await accountCreationStage(probe, operator);
await mailStage(probe, operator, managed, "contract-managed@example.test");
await accountAccessStage(probe, operator, fixture.subject);
const issued = await accountSafeguardStage(probe, operator, fixture.subject);
await forcedChangeStage(probe, fixture.subject, issued);
await contactProofStage(probe, fixture.passwordless);

const application = await registrationStage(probe, operator);
await consentStage(probe, person, application);
await deviceStage(probe, person, application);
await impersonationStage(probe, operator, application, managed);
await platformStage(probe, operator, application);
await ownedMiniProgramStage(probe, operator);
await dynamicApplicationStage(probe, operator);
await eventDeliveryStage(probe, operator);
await testMessageStage(probe, operator);

await accountRemovalStage(probe, operator, managed, person);
await auditStage(probe, operator);
await departureStage(probe, person);
await signOutNoticeStage(probe, operator, application);
await consoleDepartureStage(probe, operator);

const report = probe.report();
for (const problem of report.problems) process.stderr.write(problem + "\n");
process.stdout.write(JSON.stringify(report));
