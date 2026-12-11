const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

// Durée d'un "mois" de bourse. 60 s en démonstration pour voir les versements en direct.
const PAYMENT_INTERVAL = Number(process.env.PAYMENT_INTERVAL || 60);

async function main() {
  const [ministry, university, amine, sarra, youssef, fondation] = await hre.ethers.getSigners();
  const eth = (v) => hre.ethers.parseEther(String(v));

  console.log("--------------------------------------------------");
  console.log(" BourseChain - Déploiement");
  console.log(` Ministère  : ${ministry.address}`);
  console.log(` Université : ${university.address}`);
  console.log(` 1 mois de bourse = ${PAYMENT_INTERVAL} secondes`);
  console.log("--------------------------------------------------");

  const Factory = await hre.ethers.getContractFactory("ScholarshipFund");
  const fund = await Factory.connect(ministry).deploy(university.address, PAYMENT_INTERVAL);
  await fund.waitForDeployment();
  const address = await fund.getAddress();
  console.log(`✅ Contrat déployé : ${address}`);

  // Alimentation du fonds : ministère + fondation partenaire
  await (await fund.connect(ministry).deposit({ value: eth(60) })).wait();
  await (await fund.connect(fondation).deposit({ value: eth(20) })).wait();
  console.log("✅ Fonds alimenté : 60 ETH (ministère) + 20 ETH (fondation)");

  // L'université propose 3 étudiants
  await (await fund.connect(university).nominateStudent(amine.address, "Amine Ben Salah", "ETU-2026-001")).wait();
  await (await fund.connect(university).nominateStudent(sarra.address, "Sarra Trabelsi", "ETU-2026-002")).wait();
  await (await fund.connect(university).nominateStudent(youssef.address, "Youssef Gharbi", "ETU-2026-003")).wait();
  console.log("✅ 3 étudiants proposés par l'université");

  // Le ministère approuve 2 bourses, la 3e reste en attente pour la démonstration
  await (await fund.connect(ministry).approveScholarship(amine.address, eth(1), 10)).wait();
  await (await fund.connect(ministry).approveScholarship(sarra.address, eth("1.5"), 10)).wait();
  console.log("✅ 2 bourses approuvées (Amine 1 ETH/mois, Sarra 1,5 ETH/mois, 10 mois)");
  console.log(`⏳ Youssef (${youssef.address}) en attente de décision du ministère`);

  const artifact = await hre.artifacts.readArtifact("ScholarshipFund");
  const data = {
    address,
    abi: artifact.abi,
    paymentInterval: PAYMENT_INTERVAL,
    accounts: {
      ministry: ministry.address,
      university: university.address,
      amine: amine.address,
      sarra: sarra.address,
      youssef: youssef.address,
      fondation: fondation.address,
    },
  };
  fs.writeFileSync(
    path.join(__dirname, "..", "frontend", "src", "contractData.json"),
    JSON.stringify(data, null, 2)
  );
  console.log("✅ Configuration écrite dans frontend/src/contractData.json");
  console.log("--------------------------------------------------");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
