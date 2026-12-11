// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title ScholarshipFund (BourseChain)
 * @notice Distribution transparente de bourses étudiantes.
 *
 *  Acteurs :
 *  - Ministère / fondation (déployeur) : approuve ou refuse les bourses, fixe le montant
 *    mensuel et la durée, révoque une bourse, retire uniquement l'excédent non engagé.
 *  - Université : propose les étudiants et déclare s'ils sont toujours inscrits.
 *    Un étudiant déclaré non inscrit est suspendu immédiatement : plus aucun versement.
 *  - Étudiant boursier : réclame lui-même ses mensualités acquises (modèle "pull").
 *  - Tout le monde : peut alimenter le fonds et auditer chaque versement via les événements.
 *
 *  Garantie budgétaire : une bourse n'est approuvée que si le fonds couvre la totalité
 *  de son montant (mensualité x durée). Ces sommes sont "engagées" et le ministère ne
 *  peut pas les retirer : une bourse approuvée est donc toujours payable.
 */
contract ScholarshipFund {
    enum Status { None, Nominated, Active, Suspended, Rejected, Revoked, Completed }

    struct Scholar {
        address wallet;
        string fullName;
        string studentId;
        Status status;
        uint256 monthlyAmount;  // en wei
        uint256 totalMonths;    // durée de la bourse
        uint256 monthsPaid;     // mensualités déjà versées
        uint256 monthsCredited; // mensualités acquises mais pas encore réclamées
        uint256 lastAccrual;    // début de la période en cours
        uint256 totalReceived;  // total versé à l'étudiant (wei)
        uint256 nominatedAt;
    }

    address public ministry;
    address public university;
    uint256 public immutable paymentInterval; // durée d'un "mois" en secondes

    uint256 public totalDeposited;
    uint256 public totalPaid;
    uint256 public totalWithdrawn;
    uint256 public committedFunds; // somme restant due à toutes les bourses en cours

    mapping(address => Scholar) private scholars;
    mapping(bytes32 => address) public studentIdOwner; // matricule -> portefeuille (anti-doublon)
    address[] private scholarList;

    bool private locked;

    event FundsDeposited(address indexed from, uint256 amount);
    event StudentNominated(address indexed student, string studentId, string fullName);
    event ScholarshipApproved(address indexed student, uint256 monthlyAmount, uint256 totalMonths);
    event NominationRejected(address indexed student);
    event EnrollmentUpdated(address indexed student, bool enrolled, string reason);
    event ScholarshipRevoked(address indexed student, uint256 releasedFunds);
    event PaymentClaimed(address indexed student, uint256 months, uint256 amount);
    event ScholarshipCompleted(address indexed student);
    event SurplusWithdrawn(address indexed to, uint256 amount);
    event UniversityChanged(address indexed previousUniversity, address indexed newUniversity);

    modifier onlyMinistry() {
        require(msg.sender == ministry, "Reserve au ministere");
        _;
    }

    modifier onlyUniversity() {
        require(msg.sender == university, "Reserve a l'universite");
        _;
    }

    modifier nonReentrant() {
        require(!locked, "Reentrance interdite");
        locked = true;
        _;
        locked = false;
    }

    constructor(address _university, uint256 _paymentInterval) {
        require(_university != address(0) && _university != msg.sender, "Universite invalide");
        require(_paymentInterval > 0, "Intervalle invalide");
        ministry = msg.sender;
        university = _university;
        paymentInterval = _paymentInterval;
    }

    // ---------------------------------------------------------------- Fonds

    receive() external payable {
        _deposit();
    }

    /// @notice N'importe qui (ministère, fondation, donateur) peut alimenter le fonds.
    function deposit() external payable {
        _deposit();
    }

    function _deposit() private {
        require(msg.value > 0, "Montant nul");
        totalDeposited += msg.value;
        emit FundsDeposited(msg.sender, msg.value);
    }

    /// @notice Fonds disponibles pour de nouvelles bourses (solde - engagements).
    function availableFunds() public view returns (uint256) {
        return address(this).balance - committedFunds;
    }

    /// @notice Le ministère ne peut retirer que l'excédent non engagé.
    function withdrawSurplus(uint256 _amount) external onlyMinistry nonReentrant {
        require(_amount > 0, "Montant nul");
        require(_amount <= availableFunds(), "Fonds engages pour des bourses en cours");
        totalWithdrawn += _amount;
        (bool ok, ) = payable(ministry).call{value: _amount}("");
        require(ok, "Transfert echoue");
        emit SurplusWithdrawn(ministry, _amount);
    }

    // ---------------------------------------------------------------- Université

    function nominateStudent(address _student, string calldata _fullName, string calldata _studentId)
        external
        onlyUniversity
    {
        require(_student != address(0), "Adresse invalide");
        require(_student != ministry && _student != university, "Role incompatible avec une bourse");
        require(bytes(_fullName).length > 0 && bytes(_studentId).length > 0, "Nom et matricule obligatoires");

        Scholar storage s = scholars[_student];
        require(s.status == Status.None || s.status == Status.Rejected, "Etudiant deja propose ou boursier");

        bytes32 idHash = keccak256(bytes(_studentId));
        address owner = studentIdOwner[idHash];
        require(owner == address(0) || owner == _student, "Matricule deja associe a un autre portefeuille");

        if (s.status == Status.None) {
            scholarList.push(_student);
        }
        studentIdOwner[idHash] = _student;

        s.wallet = _student;
        s.fullName = _fullName;
        s.studentId = _studentId;
        s.status = Status.Nominated;
        s.nominatedAt = block.timestamp;

        emit StudentNominated(_student, _studentId, _fullName);
    }

    /**
     * @notice L'université déclare l'étudiant inscrit ou non inscrit.
     *  Non inscrit : la bourse est suspendue immédiatement. Les mensualités déjà acquises
     *  sont conservées mais ne peuvent pas être réclamées tant que la suspension dure,
     *  et aucune nouvelle mensualité n'est acquise.
     *  Réinscrit : la bourse reprend à partir de maintenant.
     */
    function setEnrollment(address _student, bool _enrolled, string calldata _reason) external onlyUniversity {
        Scholar storage s = scholars[_student];
        if (_enrolled) {
            require(s.status == Status.Suspended, "Bourse non suspendue");
            s.status = Status.Active;
            s.lastAccrual = block.timestamp;
        } else {
            require(s.status == Status.Active, "Bourse non active");
            _accrue(s);
            s.status = Status.Suspended;
        }
        emit EnrollmentUpdated(_student, _enrolled, _reason);
    }

    // ---------------------------------------------------------------- Ministère

    function approveScholarship(address _student, uint256 _monthlyAmount, uint256 _totalMonths)
        external
        onlyMinistry
    {
        Scholar storage s = scholars[_student];
        require(s.status == Status.Nominated, "Aucune proposition en attente");
        require(_monthlyAmount > 0, "Montant mensuel nul");
        require(_totalMonths > 0 && _totalMonths <= 24, "Duree invalide (1 a 24 mois)");

        uint256 obligation = _monthlyAmount * _totalMonths;
        require(availableFunds() >= obligation, "Budget insuffisant pour garantir la bourse");

        s.status = Status.Active;
        s.monthlyAmount = _monthlyAmount;
        s.totalMonths = _totalMonths;
        s.monthsPaid = 0;
        s.monthsCredited = 0;
        s.lastAccrual = block.timestamp;
        committedFunds += obligation;

        emit ScholarshipApproved(_student, _monthlyAmount, _totalMonths);
    }

    function rejectNomination(address _student) external onlyMinistry {
        Scholar storage s = scholars[_student];
        require(s.status == Status.Nominated, "Aucune proposition en attente");
        s.status = Status.Rejected;
        emit NominationRejected(_student);
    }

    /// @notice Révocation (fraude, abandon...) : les mensualités non versées sont annulées
    ///         et le montant correspondant redevient disponible.
    function revokeScholarship(address _student) external onlyMinistry {
        Scholar storage s = scholars[_student];
        require(s.status == Status.Active || s.status == Status.Suspended, "Bourse non revocable");

        uint256 released = s.monthlyAmount * (s.totalMonths - s.monthsPaid);
        committedFunds -= released;
        s.monthsCredited = 0;
        s.status = Status.Revoked;

        emit ScholarshipRevoked(_student, released);
    }

    function setUniversity(address _newUniversity) external onlyMinistry {
        require(_newUniversity != address(0) && _newUniversity != ministry, "Adresse invalide");
        require(scholars[_newUniversity].status == Status.None, "Adresse deja enregistree comme etudiant");
        emit UniversityChanged(university, _newUniversity);
        university = _newUniversity;
    }

    // ---------------------------------------------------------------- Étudiant

    /// @notice L'étudiant réclame toutes ses mensualités acquises.
    function claim() external nonReentrant {
        Scholar storage s = scholars[msg.sender];
        require(s.status != Status.None, "Vous n'etes pas boursier");
        require(s.status != Status.Suspended, "Bourse suspendue : inscription non confirmee");
        require(s.status == Status.Active, "Bourse inactive");

        _accrue(s);
        uint256 months = s.monthsCredited;
        require(months > 0, "Aucune mensualite disponible pour le moment");
        uint256 amount = months * s.monthlyAmount;

        // Effets avant l'interaction (Checks-Effects-Interactions)
        s.monthsCredited = 0;
        s.monthsPaid += months;
        s.totalReceived += amount;
        totalPaid += amount;
        committedFunds -= amount;
        bool completed = s.monthsPaid == s.totalMonths;
        if (completed) {
            s.status = Status.Completed;
        }

        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "Transfert echoue");

        emit PaymentClaimed(msg.sender, months, amount);
        if (completed) {
            emit ScholarshipCompleted(msg.sender);
        }
    }

    // ---------------------------------------------------------------- Calcul des mensualités

    function _pendingMonths(Scholar storage s) private view returns (uint256 months, uint256 elapsed) {
        if (s.status != Status.Active) return (0, 0);
        elapsed = (block.timestamp - s.lastAccrual) / paymentInterval;
        uint256 remaining = s.totalMonths - s.monthsPaid - s.monthsCredited;
        months = elapsed < remaining ? elapsed : remaining;
    }

    function _accrue(Scholar storage s) private {
        (uint256 months, uint256 elapsed) = _pendingMonths(s);
        if (elapsed == 0) return;
        s.monthsCredited += months;
        s.lastAccrual += elapsed * paymentInterval;
    }

    // ---------------------------------------------------------------- Lecture (gratuite)

    /// @return months mensualités acquises, amount montant correspondant (wei)
    function claimable(address _student) external view returns (uint256 months, uint256 amount) {
        Scholar storage s = scholars[_student];
        (uint256 pending, ) = _pendingMonths(s);
        months = s.monthsCredited + pending;
        amount = months * s.monthlyAmount;
    }

    function getScholar(address _student) external view returns (Scholar memory) {
        return scholars[_student];
    }

    function getScholars() external view returns (Scholar[] memory list) {
        list = new Scholar[](scholarList.length);
        for (uint256 i = 0; i < scholarList.length; i++) {
            list[i] = scholars[scholarList[i]];
        }
    }

    function getStats()
        external
        view
        returns (
            uint256 balance,
            uint256 committed,
            uint256 available,
            uint256 deposited,
            uint256 paid,
            uint256 withdrawn,
            uint256 activeScholars
        )
    {
        for (uint256 i = 0; i < scholarList.length; i++) {
            if (scholars[scholarList[i]].status == Status.Active) activeScholars++;
        }
        return (
            address(this).balance,
            committedFunds,
            availableFunds(),
            totalDeposited,
            totalPaid,
            totalWithdrawn,
            activeScholars
        );
    }
}
