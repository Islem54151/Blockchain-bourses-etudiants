const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const MONTH = 30 * 24 * 60 * 60; // 30 jours
const eth = (v) => ethers.parseEther(String(v));
const Status = { None: 0, Nominated: 1, Active: 2, Suspended: 3, Rejected: 4, Revoked: 5, Completed: 6 };

describe("BourseChain - Distribution de bourses étudiantes", function () {
  let fund, ministry, university, amine, sarra, intrus, donateur;

  beforeEach(async function () {
    [ministry, university, amine, sarra, intrus, donateur] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("ScholarshipFund");
    fund = await Factory.connect(ministry).deploy(university.address, MONTH);
    await fund.waitForDeployment();
  });

  // Fonds de 20 ETH + Amine proposé et approuvé (1 ETH/mois pendant 10 mois)
  async function setupActiveScholar() {
    await fund.connect(ministry).deposit({ value: eth(20) });
    await fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001");
    await fund.connect(ministry).approveScholarship(amine.address, eth(1), 10);
  }

  describe("1. Initialisation", function () {
    it("attribue les rôles ministère et université", async function () {
      expect(await fund.ministry()).to.equal(ministry.address);
      expect(await fund.university()).to.equal(university.address);
      expect(await fund.paymentInterval()).to.equal(MONTH);
    });

    it("refuse une université invalide au déploiement", async function () {
      const Factory = await ethers.getContractFactory("ScholarshipFund");
      await expect(Factory.connect(ministry).deploy(ethers.ZeroAddress, MONTH)).to.be.revertedWith("Universite invalide");
      await expect(Factory.connect(ministry).deploy(ministry.address, MONTH)).to.be.revertedWith("Universite invalide");
    });
  });

  describe("2. Alimentation du fonds", function () {
    it("accepte les dépôts de n'importe qui et les trace", async function () {
      await expect(fund.connect(donateur).deposit({ value: eth(5) }))
        .to.emit(fund, "FundsDeposited").withArgs(donateur.address, eth(5));
      await donateur.sendTransaction({ to: await fund.getAddress(), value: eth(1) });
      expect(await fund.totalDeposited()).to.equal(eth(6));
      expect(await fund.availableFunds()).to.equal(eth(6));
    });

    it("refuse un dépôt nul", async function () {
      await expect(fund.deposit({ value: 0 })).to.be.revertedWith("Montant nul");
    });
  });

  describe("3. Proposition par l'université", function () {
    it("permet à l'université de proposer un étudiant", async function () {
      await expect(fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001"))
        .to.emit(fund, "StudentNominated");
      const s = await fund.getScholar(amine.address);
      expect(s.status).to.equal(Status.Nominated);
      expect(s.studentId).to.equal("ETU-001");
    });

    it("refuse une proposition faite par un autre acteur", async function () {
      await expect(fund.connect(intrus).nominateStudent(intrus.address, "X", "ETU-999"))
        .to.be.revertedWith("Reserve a l'universite");
    });

    it("refuse un même matricule sur deux portefeuilles (anti-doublon)", async function () {
      await fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001");
      await expect(fund.connect(university).nominateStudent(sarra.address, "Faux", "ETU-001"))
        .to.be.revertedWith("Matricule deja associe a un autre portefeuille");
    });

    it("refuse de proposer deux fois le même étudiant", async function () {
      await fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001");
      await expect(fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001"))
        .to.be.revertedWith("Etudiant deja propose ou boursier");
    });
  });

  describe("4. Décision du ministère", function () {
    it("approuve une bourse et engage son montant total", async function () {
      await setupActiveScholar();
      expect((await fund.getScholar(amine.address)).status).to.equal(Status.Active);
      expect(await fund.committedFunds()).to.equal(eth(10));
      expect(await fund.availableFunds()).to.equal(eth(10));
    });

    it("refuse une bourse que le fonds ne peut pas couvrir entièrement", async function () {
      await fund.deposit({ value: eth(5) });
      await fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001");
      await expect(fund.connect(ministry).approveScholarship(amine.address, eth(1), 10))
        .to.be.revertedWith("Budget insuffisant pour garantir la bourse");
    });

    it("refuse une approbation faite par l'université", async function () {
      await fund.deposit({ value: eth(20) });
      await fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001");
      await expect(fund.connect(university).approveScholarship(amine.address, eth(1), 10))
        .to.be.revertedWith("Reserve au ministere");
    });

    it("permet de refuser une proposition, puis de la reproposer", async function () {
      await fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001");
      await fund.connect(ministry).rejectNomination(amine.address);
      expect((await fund.getScholar(amine.address)).status).to.equal(Status.Rejected);
      await fund.connect(university).nominateStudent(amine.address, "Amine B.", "ETU-001");
      expect((await fund.getScholar(amine.address)).status).to.equal(Status.Nominated);
    });
  });

  describe("5. Versement des mensualités", function () {
    it("ne verse rien avant la fin du premier mois", async function () {
      await setupActiveScholar();
      await expect(fund.connect(amine).claim()).to.be.revertedWith("Aucune mensualite disponible pour le moment");
    });

    it("verse les mensualités acquises après plusieurs mois", async function () {
      await setupActiveScholar();
      await time.increase(3 * MONTH);
      const [months, amount] = await fund.claimable(amine.address);
      expect(months).to.equal(3n);
      expect(amount).to.equal(eth(3));

      const tx = fund.connect(amine).claim();
      await expect(tx).to.changeEtherBalances([fund, amine], [eth(-3), eth(3)]);
      await expect(tx).to.emit(fund, "PaymentClaimed").withArgs(amine.address, 3, eth(3));

      expect(await fund.totalPaid()).to.equal(eth(3));
      expect(await fund.committedFunds()).to.equal(eth(7));
    });

    it("plafonne à la durée de la bourse puis la clôture", async function () {
      await setupActiveScholar();
      await time.increase(15 * MONTH);
      const tx = fund.connect(amine).claim();
      await expect(tx).to.changeEtherBalance(amine, eth(10));
      await expect(tx).to.emit(fund, "ScholarshipCompleted");
      expect((await fund.getScholar(amine.address)).status).to.equal(Status.Completed);
      expect(await fund.committedFunds()).to.equal(0n);
      await time.increase(MONTH);
      await expect(fund.connect(amine).claim()).to.be.revertedWith("Bourse inactive");
    });

    it("refuse un retrait par un non-boursier", async function () {
      await setupActiveScholar();
      await time.increase(MONTH);
      await expect(fund.connect(intrus).claim()).to.be.revertedWith("Vous n'etes pas boursier");
    });
  });

  describe("6. Suspension automatique (étudiant non inscrit)", function () {
    it("bloque les versements dès que l'université déclare l'étudiant non inscrit", async function () {
      await setupActiveScholar();
      await time.increase(2 * MONTH);
      await expect(fund.connect(university).setEnrollment(amine.address, false, "Abandon des cours"))
        .to.emit(fund, "EnrollmentUpdated").withArgs(amine.address, false, "Abandon des cours");
      await expect(fund.connect(amine).claim()).to.be.revertedWith("Bourse suspendue : inscription non confirmee");
    });

    it("n'acquiert aucune mensualité pendant la suspension et conserve les mois déjà acquis", async function () {
      await setupActiveScholar();
      await time.increase(2 * MONTH);
      await fund.connect(university).setEnrollment(amine.address, false, "Non reinscrit");
      await time.increase(4 * MONTH); // 4 mois de suspension : rien n'est acquis
      await fund.connect(university).setEnrollment(amine.address, true, "Reinscription");
      await time.increase(MONTH);

      const [months] = await fund.claimable(amine.address);
      expect(months).to.equal(3n); // 2 mois avant suspension + 1 mois après
      await expect(fund.connect(amine).claim()).to.changeEtherBalance(amine, eth(3));
    });
  });

  describe("7. Révocation et retrait de l'excédent", function () {
    it("révoque une bourse et libère les fonds non versés", async function () {
      await setupActiveScholar();
      await time.increase(2 * MONTH);
      await fund.connect(amine).claim();
      await expect(fund.connect(ministry).revokeScholarship(amine.address))
        .to.emit(fund, "ScholarshipRevoked").withArgs(amine.address, eth(8));
      expect(await fund.committedFunds()).to.equal(0n);
      await time.increase(MONTH);
      await expect(fund.connect(amine).claim()).to.be.revertedWith("Bourse inactive");
    });

    it("empêche le ministère de retirer des fonds engagés", async function () {
      await setupActiveScholar(); // 20 déposés, 10 engagés
      await expect(fund.connect(ministry).withdrawSurplus(eth(11)))
        .to.be.revertedWith("Fonds engages pour des bourses en cours");
      await expect(fund.connect(ministry).withdrawSurplus(eth(10)))
        .to.changeEtherBalance(ministry, eth(10));
      expect(await fund.availableFunds()).to.equal(0n);
    });

    it("refuse un retrait par un autre acteur que le ministère", async function () {
      await fund.deposit({ value: eth(5) });
      await expect(fund.connect(intrus).withdrawSurplus(eth(1))).to.be.revertedWith("Reserve au ministere");
    });
  });
});
