import 'dart:convert';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

typedef CloudAccount = ({String id, String email, String fullName});

class SkillverseCloud {
  SkillverseCloud._(this._auth, this._preferences, this._endpoint);

  final FirebaseAuth _auth;
  final SharedPreferences _preferences;
  final Uri _endpoint;
  static const _rememberKey = 'skillverse.firebase.remember';

  static Future<SkillverseCloud?> initialize() async {
    const endpoint = String.fromEnvironment('SKILLVERSE_API_URL');
    if (endpoint.isEmpty) return null;
    final uri = Uri.parse(endpoint);
    if (uri.scheme != 'https' || uri.host.isEmpty) {
      throw StateError('Configure an HTTPS SkillVerse API URL.');
    }
    await Firebase.initializeApp();
    final auth = FirebaseAuth.instance;
    final preferences = await SharedPreferences.getInstance();
    if (preferences.getBool(_rememberKey) != true) await auth.signOut();
    return SkillverseCloud._(auth, preferences, uri);
  }

  CloudAccount? _account(User? user) {
    final email = user?.email;
    if (user == null || email == null) return null;
    return (id: user.uid, email: email, fullName: user.displayName ?? '');
  }

  CloudAccount? get currentAccount => _account(_auth.currentUser);

  Stream<CloudAccount?> get accountChanges =>
      _auth.authStateChanges().map(_account);

  Future<void> signUp(String name, String email, String password) async {
    await _preferences.setBool(_rememberKey, false);
    final credential = await _auth.createUserWithEmailAndPassword(
      email: email,
      password: password,
    );
    try {
      await credential.user!.updateDisplayName(name);
    } finally {
      await _auth.signOut();
    }
  }

  Future<CloudAccount> signIn(
    String email,
    String password,
    bool remember,
  ) async {
    await _preferences.setBool(_rememberKey, remember);
    final credential = await _auth.signInWithEmailAndPassword(
      email: email,
      password: password,
    );
    final account = _account(credential.user);
    if (account == null) {
      await signOut();
      throw FirebaseAuthException(code: 'invalid-credential');
    }
    return account;
  }

  Future<void> signOut() async {
    await _preferences.setBool(_rememberKey, false);
    await _auth.signOut();
  }

  Future<void> changePassword(
    String email,
    String oldPassword,
    String password,
  ) async {
    final credential = await _auth.signInWithEmailAndPassword(
      email: email,
      password: oldPassword,
    );
    try {
      await credential.user!.updatePassword(password);
    } finally {
      await signOut();
    }
  }

  Future<CloudAccount?> updateDisplayName(String name) async {
    final user = _auth.currentUser!;
    await user.updateDisplayName(name);
    await user.getIdToken(true);
    return _account(_auth.currentUser);
  }

  Future<Object?> _call(
    String path, {
    Map<String, String>? query,
    Map<String, Object?>? body,
    String? expectedUser,
  }) async {
    final user = _auth.currentUser;
    if (user == null || (expectedUser != null && user.uid != expectedUser)) {
      throw StateError('The active account changed.');
    }
    final token = await user.getIdToken();
    final uri = _endpoint.resolve(path).replace(queryParameters: query);
    final headers = {'Authorization': 'Bearer $token'};
    final response =
        await (body == null
                ? http.get(uri, headers: headers)
                : http.post(
                    uri,
                    headers: {...headers, 'Content-Type': 'application/json'},
                    body: jsonEncode(body),
                  ))
            .timeout(const Duration(seconds: 12));
    if (response.statusCode != 200) {
      throw StateError('SkillVerse API returned HTTP ${response.statusCode}.');
    }
    return jsonDecode(response.body);
  }

  Future<void> submitResult(
    String ownerId,
    String source,
    Map<String, dynamic> answers,
  ) async {
    await _call(
      '/v1/results',
      expectedUser: ownerId,
      body: {'source': source, 'answers': answers},
    );
  }

  Future<Map<String, int>> syncProgress(
    String ownerId,
    Map<String, int> entries,
  ) async {
    final result = await _call(
      '/v1/progress',
      body: {'entries': entries},
      expectedUser: ownerId,
    );
    return Map<String, int>.from(result as Map);
  }

  Future<List<LeaderboardEntry>> leaderboard(String period) async {
    final rows = await _call('/v1/rankings', query: {'period': period}) as List;
    return rows.map((row) {
      final json = row as Map<String, dynamic>;
      return LeaderboardEntry(
        name: json['full_name'] as String? ?? '',
        points: json['points'] as int,
        rank: json['rank'] as int?,
        isYou: json['is_you'] as bool,
      );
    }).toList();
  }
}

class LeaderboardEntry {
  const LeaderboardEntry({
    required this.name,
    required this.points,
    required this.rank,
    required this.isYou,
  });

  final String name;
  final int points;
  final int? rank;
  final bool isYou;
}
